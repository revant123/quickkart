import { createHash } from 'node:crypto';
import type { z } from 'zod';
import { withTransaction, withRetry } from '../database/pool.js';
import { config } from '../config/env.js';
import { HttpError } from '../utils/httpError.js';
import { notifyLive, type StockItem } from '../realtime/liveUpdates.js';
import * as addressRepository from '../repositories/address.repository.js';
import * as idempotencyRepository from '../repositories/idempotency.repository.js';
import * as inventoryRepository from '../repositories/inventory.repository.js';
import * as orderRepository from '../repositories/order.repository.js';
import * as slotRepository from '../repositories/slot.repository.js';
import { CheckoutBody, type CheckoutInput } from '../validators/order.validator.js';
import { assertDelivers } from './location.service.js';
import { notifyOrder } from './notification.service.js';
import { removeOrderedLines } from './cart.service.js';

// ---------------------------------------------------------------------------
// The checkout. Solves three engineering challenges in ONE transaction:
//   1. Last item purchased twice  -> atomic conditional stock UPDATE
//   2. Too many delivery bookings -> atomic conditional slot UPDATE
//   3. Duplicate checkout requests -> idempotency key, saved with the order
// Either everything below happens, or (on any error) nothing does.
// ---------------------------------------------------------------------------

export type CheckoutResult = {
  status: number;
  body: {
    orderId: string;
    status: string;
    totalPaise: number;
    paymentMethod: 'cod' | 'online';
    paymentExpiresAt: string | null;
  };
  replay: boolean;
};

/**
 * Merges duplicate lines ("milk x1" + "milk x2" -> "milk x3") and sorts by
 * productId. Sorting gives every checkout the SAME lock order, which prevents
 * deadlocks: two orders can never each hold a row the other one is waiting for.
 */
function normaliseItems(items: CheckoutInput['items']) {
  const merged = new Map<number, number>();
  for (const it of items) merged.set(it.productId, (merged.get(it.productId) ?? 0) + it.quantity);
  return [...merged]
    .map(([productId, quantity]) => ({ productId, quantity }))
    .sort((a, b) => a.productId - b.productId);
}

export function placeOrder(userId: number, key: string, rawInput: z.input<typeof CheckoutBody>) {
  const input: CheckoutInput = CheckoutBody.parse(rawInput); // applies defaults (cash on delivery)
  // Fingerprint of the request, to detect the same key reused with a different body
  const requestHash = createHash('sha256').update(JSON.stringify(input)).digest('hex');

  return withRetry(() =>
    withTransaction(async (db): Promise<CheckoutResult> => {
      // ---- 1. Claim the idempotency key ---------------------------------
      // A request with the same key running right now makes this wait; then it
      // finds the key taken, and we return the saved response instead of buying again.
      if (!(await idempotencyRepository.claim(db, userId, key, requestHash))) {
        const saved = await idempotencyRepository.find(db, userId, key);
        if (saved.request_hash !== requestHash) throw new HttpError(422, 'idempotency_key_reused');
        return { status: saved.response_code, body: saved.response_body, replay: true };
      }

      // ---- 1b. Where is it going? A saved address must be the customer's own
      // and inside the store's delivery area.
      let delivery = { text: input.address ?? '', phone: null as string | null, lat: null as number | null, lng: null as number | null };
      if (input.addressId !== undefined) {
        const a = await addressRepository.findForDelivery(db, input.addressId, userId);
        if (!a) throw new HttpError(404, 'address_not_found');
        await assertDelivers(db, input.storeId, a);
        delivery = {
          // A COPY of the address: editing it later never changes this order
          text: [a.line1, a.line2, `${a.city} ${a.pincode}`].filter(Boolean).join(', '),
          phone: a.phone,
          lat: a.lat,
          lng: a.lng,
        };
      }

      // ---- 2. Reserve a delivery slot (capacity-safe) --------------------
      // (The slot is always locked BEFORE any inventory row: fixed lock order.)
      const slot = await slotRepository.reserve(db, input.slotId, input.storeId);
      if (!slot) throw new HttpError(409, 'slot_unavailable');

      // ---- 3. Take stock atomically, item by item, in productId order ----
      // The price comes from the database, never from the client.
      let total = 0;
      const lines: { productId: number; quantity: number; unitPrice: number }[] = [];
      const stockAfter: StockItem[] = [];
      for (const it of normaliseItems(input.items)) {
        const taken = await inventoryRepository.takeStock(db, input.storeId, it.productId, it.quantity);
        if (!taken) {
          // Throwing rolls back EVERYTHING: the slot booking, stock already
          // taken for earlier items, and the idempotency key.
          throw new HttpError(409, 'out_of_stock', { productId: it.productId });
        }
        total += taken.price_paise * it.quantity;
        lines.push({ ...it, unitPrice: taken.price_paise });
        stockAfter.push({ productId: it.productId, stock: taken.stock });
      }

      // ---- 4. Create the order and its lines -----------------------------
      // Online orders hold their stock and slot place for PAYMENT_EXPIRY_MINUTES.
      // If payment doesn't arrive by then, a job cancels them and releases both.
      const online = input.paymentMethod === 'online';
      const order = await orderRepository.insert(db, {
        userId, storeId: input.storeId, slotId: input.slotId, totalPaise: total,
        address: delivery.text, addressId: input.addressId ?? null, phone: delivery.phone,
        lat: delivery.lat, lng: delivery.lng, paymentMethod: input.paymentMethod,
        status: online ? 'PENDING_PAYMENT' : 'PLACED', paymentStatus: online ? 'pending' : 'unpaid',
        paymentExpiryMinutes: config.PAYMENT_EXPIRY_MINUTES,
      });
      for (const l of lines) await orderRepository.insertItem(db, order.id, l);
      // The ordered lines leave the customer's saved cart (same transaction: if the
      // order rolls back, the cart keeps them too)
      await removeOrderedLines(db, userId, input.storeId, lines.map((l) => l.productId));

      // ---- Live updates: queued now, delivered only if this transaction commits
      await notifyLive(db, { type: 'stock', storeId: input.storeId, items: stockAfter });
      await notifyLive(db, { type: 'slot', storeId: input.storeId, slotId: input.slotId, free: slot.free });
      await notifyLive(db, {
        type: 'order', storeId: input.storeId, userId, orderId: Number(order.id), status: order.status,
      });

      // Confirmation email + SMS, saved in the outbox with the order (sent after commit).
      // Online orders get theirs when the payment arrives.
      if (!online) await notifyOrder(db, order.id, 'order_placed');

      // ---- 5. Save the response with the key (commits with the order) ---
      const body = {
        orderId: String(order.id),
        status: order.status,
        totalPaise: order.total_paise,
        paymentMethod: order.payment_method,
        paymentExpiresAt: order.payment_expires_at ? new Date(order.payment_expires_at).toISOString() : null,
      };
      await idempotencyRepository.saveResponse(db, userId, key, 201, body);
      return { status: 201, body, replay: false };
    }),
  );
}
