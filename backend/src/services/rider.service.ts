import { pool, withTransaction } from '../database/pool.js';
import { HttpError } from '../utils/httpError.js';
import { notifyLive } from '../realtime/liveUpdates.js';
import type { SessionUser } from '../types/auth.js';
import * as orderRepository from '../repositories/order.repository.js';
import * as riderRepository from '../repositories/rider.repository.js';
import * as storeRepository from '../repositories/store.repository.js';
import * as userRepository from '../repositories/user.repository.js';
import { notifyOrder } from './notification.service.js';

// ---------------------------------------------------------------------------
// Delivery riders. Each rider works for ONE store (users.store_id).
//
//   PACKED (no rider) --pick up--> OUT_FOR_DELIVERY (this rider) --deliver--> DELIVERED
//
// Picking up is a race: several riders see the same packed order and tap
// "Pick up" together. One conditional UPDATE decides it, the same pattern as the
// last item in stock: "... WHERE status = 'PACKED' AND rider_id IS NULL".
// The first UPDATE locks the row; the others wait, re-check, match nothing, 409.
// ---------------------------------------------------------------------------

/** Packed orders nobody has taken, and the ones on my bike now. */
export async function board(rider: SessionUser) {
  const [ready, mine, store] = await Promise.all([
    orderRepository.listReadyForPickup(rider.storeId),
    orderRepository.listOutWithRider(rider.id),
    storeRepository.findForRider(rider.storeId),
  ]);
  return { store, ready, mine };
}

/** 409 already_taken (another rider won) or not_ready. */
export async function pickUp(rider: SessionUser, orderId: number) {
  const row = await withTransaction(async (db) => {
    const o = await orderRepository.pickUp(db, orderId, rider.id, rider.storeId);
    if (!o) return null;
    await notifyOrder(db, o.id, 'order_out_for_delivery'); // email + SMS with the rider's name
    await notifyLive(db, {
      type: 'order', storeId: Number(o.store_id), userId: Number(o.user_id), orderId: Number(o.id), status: 'OUT_FOR_DELIVERY',
    });
    return o;
  });
  if (!row) {
    const found = rider.storeId === null ? undefined : await orderRepository.findStatus(pool, orderId, { storeId: rider.storeId });
    if (!found) throw new HttpError(404, 'order_not_found');
    throw new HttpError(409, found.rider_id ? 'already_taken' : 'not_ready', { status: found.status });
  }
  return { id: String(row.id), status: 'OUT_FOR_DELIVERY' };
}

/** 404 not mine | 409 not out for delivery. */
export async function deliver(rider: SessionUser, orderId: number) {
  const row = await withTransaction(async (db) => {
    const o = await orderRepository.deliverByRider(db, orderId, rider.id);
    if (!o) return null;
    await notifyOrder(db, o.id, 'order_delivered');
    await notifyLive(db, {
      type: 'order', storeId: Number(o.store_id), userId: Number(o.user_id), orderId: Number(o.id), status: 'DELIVERED',
    });
    return o;
  });
  if (!row) {
    const found = await orderRepository.findStatus(pool, orderId, { riderId: rider.id });
    if (!found) throw new HttpError(404, 'order_not_found');
    throw new HttpError(409, 'not_out_for_delivery', { status: found.status });
  }
  return { id: String(row.id), status: 'DELIVERED' };
}

// ---- Admin: managing riders -----------------------------------------------------

export const listRiders = () => riderRepository.listWithStats();

/** Makes an existing customer a rider. Takes effect on their next request (role is checked every time). */
export async function addRider(email: string, storeId: number) {
  if (!(await storeRepository.exists(storeId))) throw new HttpError(404, 'store_not_found');
  const rider = await riderRepository.makeRider(email, storeId);
  if (!rider) {
    throw (await userRepository.existsByEmail(email))
      ? new HttpError(409, 'cannot_change_admin')
      : new HttpError(404, 'user_not_found');
  }
  return rider;
}

/** Back to customer. 409 while they're carrying an order. */
export async function removeRider(id: number) {
  if (await riderRepository.demote(id)) return;
  if ((await userRepository.findRole(id)) !== 'rider') throw new HttpError(404, 'rider_not_found');
  throw new HttpError(409, 'rider_has_deliveries');
}
