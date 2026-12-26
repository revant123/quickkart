import { pool, withTransaction } from '../database/pool.js';
import { HttpError } from '../utils/httpError.js';
import { notifyLive } from '../realtime/liveUpdates.js';
import type { SessionUser } from '../types/auth.js';
import * as orderRepository from '../repositories/order.repository.js';
import * as riderRepository from '../repositories/rider.repository.js';
import * as storeRepository from '../repositories/store.repository.js';
import * as tripRepository from '../repositories/trip.repository.js';
import * as userRepository from '../repositories/user.repository.js';
import { notifyOrder } from './notification.service.js';
import {
  DETOUR_TOLERANCE_MIN, TRIP_MAX_ORDERS, planInsertion, type JoinResult, type Point,
} from './batching.js';

// ---------------------------------------------------------------------------
// Delivery riders. Each rider works for ONE store (users.store_id).
//
//   PACKED (no rider) --pick up--> OUT_FOR_DELIVERY (this rider) --deliver--> DELIVERED
//
// Batching: a rider can carry up to TRIP_MAX_ORDERS orders on one trip. A pickup
// joins the trip only if the new drop-off adds at most DETOUR_TOLERANCE_MIN minutes
// of travel (see batching.ts). A rider with an empty bike always gets the order.
// A rider whose order does not fit gets 409 not_on_the_way, and the order stays
// packed for another rider.
//
// Picking up is a race: several riders see the same packed order and tap
// "Pick up" together. The rider's own row is locked first, so one rider's pickups
// and drop-offs run one at a time. Between riders, the conditional UPDATE decides:
// "... WHERE status = 'PACKED' AND rider_id IS NULL". The first UPDATE wins.
// ---------------------------------------------------------------------------

const pointOf = (lat: unknown, lng: unknown): Point | null =>
  typeof lat === 'number' && typeof lng === 'number' ? { lat, lng } : null;

/** The rider app's view of a join check against the bike. */
function joinSummary(plan: JoinResult) {
  return plan.ok
    ? { ok: true, detour_min: plan.detourMin }
    : { ok: false, reason: plan.reason, detour_min: plan.detourMin ?? null };
}

/** Packed orders nobody has taken (each with a join check against my bike), and the ones on my bike now. */
export async function board(rider: SessionUser) {
  const [ready, mine, store] = await Promise.all([
    orderRepository.listReadyForPickup(rider.storeId),
    orderRepository.listOutWithRider(rider.id),
    storeRepository.findForRider(rider.storeId),
  ]);
  const storePoint = pointOf(store?.lat, store?.lng);
  const onBike = mine.map((o: { delivery_lat: unknown; delivery_lng: unknown }) => pointOf(o.delivery_lat, o.delivery_lng));
  return {
    store,
    limits: { max_orders: TRIP_MAX_ORDERS, detour_min: DETOUR_TOLERANCE_MIN },
    ready: ready.map((o: { delivery_lat: unknown; delivery_lng: unknown }) => ({
      ...o,
      join: joinSummary(planInsertion(storePoint, onBike, pointOf(o.delivery_lat, o.delivery_lng))),
    })),
    mine,
  };
}

/**
 * 200 picked up (joins my trip, or starts one)
 * 404 order_not_found | 409 already_taken / not_ready
 * 409 trip_full (I already carry TRIP_MAX_ORDERS orders)
 * 409 not_on_the_way (the drop-off would add more than DETOUR_TOLERANCE_MIN minutes)
 */
export async function pickUp(rider: SessionUser, orderId: number) {
  const row = await withTransaction(async (db) => {
    // The trip check below must see the bike as it is, with no other change of this rider in between
    await tripRepository.lockRider(db, rider.id);

    const cand = await tripRepository.findCandidate(db, orderId);
    if (!cand || Number(cand.store_id) !== Number(rider.storeId) || cand.status !== 'PACKED' || cand.rider_id) {
      return null; // the caller works out which error to send
    }

    const onBike = await tripRepository.onBike(db, rider.id);
    const store = await tripRepository.storeCoords(db, rider.storeId);

    const plan = planInsertion(
      pointOf(store?.lat, store?.lng),
      onBike.map((o) => pointOf(o.delivery_lat, o.delivery_lng)),
      pointOf(cand.delivery_lat, cand.delivery_lng),
    );
    if (!plan.ok) {
      throw new HttpError(409, plan.reason, {
        detour_min: plan.detourMin ?? null, limit_min: DETOUR_TOLERANCE_MIN, max_orders: TRIP_MAX_ORDERS,
      });
    }

    // The conditional UPDATE is still the race decider against other riders
    const o = await orderRepository.pickUp(db, orderId, rider.id, rider.storeId);
    if (!o) return null;

    // Join the trip already on the bike, or start a new one when the bike is empty
    const tripId = onBike.find((b) => b.trip_id)?.trip_id
      ?? (await tripRepository.insertTrip(db, Number(rider.storeId), rider.id));

    // Renumber the drop-offs: the new order goes at the position the check chose
    const route = onBike.map((b) => Number(b.id));
    route.splice(plan.position, 0, Number(orderId));
    await tripRepository.renumber(db, route, tripId);

    await notifyOrder(db, o.id, 'order_out_for_delivery'); // email + SMS with the rider's name
    await notifyLive(db, {
      type: 'order', storeId: Number(o.store_id), userId: Number(o.user_id), orderId: Number(o.id), status: 'OUT_FOR_DELIVERY',
    });
    return { ...o, stop: plan.position + 1 };
  });
  if (!row) {
    const found = rider.storeId === null ? undefined : await orderRepository.findStatus(pool, orderId, { storeId: rider.storeId });
    if (!found) throw new HttpError(404, 'order_not_found');
    throw new HttpError(409, found.rider_id ? 'already_taken' : 'not_ready', { status: found.status });
  }
  return { id: String(row.id), status: 'OUT_FOR_DELIVERY', stop: row.stop };
}

/**
 * 404 not mine | 409 not out for delivery.
 * Cash on delivery: handing over the order means the cash was collected, so it's paid.
 * When the bike is empty again, the trip ends.
 */
export async function deliver(rider: SessionUser, orderId: number) {
  const row = await withTransaction(async (db) => {
    await tripRepository.lockRider(db, rider.id); // same lock as pickup
    const o = await orderRepository.deliverByRider(db, orderId, rider.id);
    if (!o) return null;
    await tripRepository.closeIfEmpty(db, o.trip_id);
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

export const listRiders = (storeId: number | null) => riderRepository.listWithStats(storeId);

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

/** Back to customer. 409 while they're carrying an order. 404 for another store's rider (store admins). */
export async function removeRider(id: number, ownStore: number | null = null) {
  if (ownStore !== null) {
    const rider = await userRepository.findSessionUser(String(id));
    if (rider?.store_id == null || Number(rider.store_id) !== ownStore) throw new HttpError(404, 'rider_not_found');
  }
  if (await riderRepository.demote(id)) return;
  if ((await userRepository.findRole(id)) !== 'rider') throw new HttpError(404, 'rider_not_found');
  throw new HttpError(409, 'rider_has_deliveries');
}
