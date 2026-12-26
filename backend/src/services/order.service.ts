import { withTransaction, withRetry, pool } from '../database/pool.js';
import { HttpError } from '../utils/httpError.js';
import { notifyLive, type StockItem } from '../realtime/liveUpdates.js';
import * as inventoryRepository from '../repositories/inventory.repository.js';
import * as orderRepository from '../repositories/order.repository.js';
import * as slotRepository from '../repositories/slot.repository.js';
import { notifyOrder } from './notification.service.js';

// Reading, cancelling and moving orders through their states.
// (Placing an order is checkout.service.ts.)

export function listForUser(userId: number) {
  return orderRepository.listForUser(userId);
}

/**
 * One order. If userId is given, the order must belong to that user.
 * Someone else's order gives 404, not 403: a 403 would confirm the order exists.
 */
export async function getOrder(orderId: number, userId?: number) {
  const order = await orderRepository.findWithItems(orderId, userId);
  if (!order) throw new HttpError(404, 'order_not_found');
  return order;
}

export type CancelReason = 'customer' | 'store' | 'payment_expired';

/**
 * Cancels an order and gives back its stock and slot place, all-or-nothing.
 * Orders can be cancelled until they leave the store (PENDING_PAYMENT, PLACED, PACKED).
 *
 * Double-cancel safety: the status UPDATE locks the order row. A second,
 * concurrent cancel waits, then re-checks the status, finds CANCELLED, matches
 * nothing, and gets 409. Stock is returned once.
 *
 * Money: a paid online order becomes refund_pending (the refund job pays it back);
 * an unpaid online order's payment is marked failed.
 *
 * reason 'payment_expired' (the expiry job) only cancels orders still waiting for
 * payment after their deadline. If the payment lands at the same moment, whichever
 * UPDATE locks the row first wins, and the other one matches nothing.
 */
export function cancelOrder(orderId: number, opts: { userId?: number; reason: CancelReason }) {
  const { userId, reason } = opts;
  const expiring = reason === 'payment_expired';
  return withRetry(() =>
    withTransaction(async (db) => {
      const order = await orderRepository.cancel(db, orderId, {
        userId: userId ?? null,
        fromStatuses: expiring ? ['PENDING_PAYMENT'] : ['PENDING_PAYMENT', 'PLACED', 'PACKED'],
        onlyIfExpired: expiring,
      });
      if (!order) {
        // Tell "doesn't exist (for you)" apart from "exists but can't be cancelled"
        const found = await orderRepository.findStatus(db, orderId, { userId: userId ?? null });
        if (!found) throw new HttpError(404, 'order_not_found');
        throw new HttpError(409, 'cannot_cancel', { status: found.status });
      }

      // Same lock order as checkout: slot first, then products by id (no deadlocks)
      const free = await slotRepository.release(db, order.slot_id);
      const stockAfter: StockItem[] = [];
      for (const it of await orderRepository.listItems(db, order.id)) {
        const stock = await inventoryRepository.returnStock(db, order.store_id, it.product_id, it.quantity);
        if (stock !== null) stockAfter.push({ productId: Number(it.product_id), stock });
      }

      const refunding = order.payment_status === 'refund_pending';
      await notifyOrder(db, order.id, 'order_cancelled', {
        reason,
        refundPaise: refunding ? order.total_paise : null,
      });

      // Live updates, sent only if this transaction commits
      const storeId = Number(order.store_id);
      await notifyLive(db, { type: 'stock', storeId, items: stockAfter });
      await notifyLive(db, { type: 'slot', storeId, slotId: Number(order.slot_id), free });
      await notifyLive(db, {
        type: 'order', storeId, userId: Number(order.user_id), orderId: Number(order.id), status: 'CANCELLED',
      });
      return { id: String(order.id), status: 'CANCELLED', paymentStatus: order.payment_status };
    }),
  );
}

// ---- Admin --------------------------------------------------------------------

export function adminList(filter: { storeId?: number; status?: string }) {
  return orderRepository.adminList(filter);
}

/** One order for an admin. `ownStore` set (a store admin): 404 for another store's order. */
export async function adminGet(orderId: number, ownStore: number | null) {
  const order = await getOrder(orderId);
  if (ownStore !== null && Number(order.store_id) !== ownStore) throw new HttpError(404, 'order_not_found');
  return order;
}

/**
 * Order status is a state machine. Each target status lists the ONLY states it may
 * come from. Enforced inside the UPDATE itself (same pattern as stock):
 *   PLACED -> PACKED -> OUT_FOR_DELIVERY -> DELIVERED,  PLACED/PACKED -> CANCELLED
 */
const ALLOWED_FROM: Record<string, string[]> = {
  PACKED: ['PLACED'],
  OUT_FOR_DELIVERY: ['PACKED'],
  DELIVERED: ['OUT_FOR_DELIVERY'],
};

/** 404 unknown order (or, for a store admin, another store's) | 409 illegal_transition */
export async function changeStatus(
  orderId: number,
  next: 'PACKED' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED',
  ownStore: number | null = null,
) {
  // An order never changes store, so checking before the transaction can't go stale
  if (ownStore !== null && !(await orderRepository.findStatus(pool, orderId, { storeId: ownStore }))) {
    throw new HttpError(404, 'order_not_found');
  }
  // Cancelling also returns stock and the slot place, so it has its own transaction
  if (next === 'CANCELLED') return cancelOrder(orderId, { reason: 'store' });

  const o = await withTransaction(async (db) => {
    const row = await orderRepository.transition(db, orderId, next, ALLOWED_FROM[next]);
    if (!row) return null;
    if (next === 'OUT_FOR_DELIVERY') await notifyOrder(db, row.id, 'order_out_for_delivery');
    if (next === 'DELIVERED') await notifyOrder(db, row.id, 'order_delivered');
    await notifyLive(db, {
      type: 'order', storeId: Number(row.store_id), userId: Number(row.user_id), orderId: Number(row.id), status: row.status,
    });
    return row;
  });
  if (o) return { id: o.id, status: o.status };
  const found = await orderRepository.findStatus(pool, orderId);
  if (!found) throw new HttpError(404, 'order_not_found');
  throw new HttpError(409, 'illegal_transition', { from: found.status, to: next });
}
