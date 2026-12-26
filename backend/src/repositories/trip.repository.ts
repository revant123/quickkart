import type { Queryable } from '../database/pool.js';

// Delivery trips: one bike run for one rider, with up to three orders on the way.
// See services/batching.ts for the rule that decides what joins a trip.

/**
 * Serialises ONE rider's pickups and drop-offs. Every trip change takes this lock
 * first, so the bike is read and changed by one request at a time. Different riders
 * don't wait for each other.
 */
export async function lockRider(db: Queryable, riderId: number) {
  await db.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [riderId]);
}

/** The order a rider wants, locked for the rest of the transaction. */
export async function findCandidate(db: Queryable, orderId: number) {
  const { rows } = await db.query(
    `SELECT id, store_id, status, rider_id, delivery_lat, delivery_lng
       FROM orders WHERE id = $1 FOR UPDATE`,
    [orderId],
  );
  return rows[0] as
    | { id: string; store_id: string; status: string; rider_id: string | null; delivery_lat: number | null; delivery_lng: number | null }
    | undefined;
}

/** Drop-offs already on this rider's bike, in route order. */
export async function onBike(db: Queryable, riderId: number) {
  const { rows } = await db.query(
    `SELECT id, trip_id, stop_seq, delivery_lat, delivery_lng FROM orders
      WHERE rider_id = $1 AND status = 'OUT_FOR_DELIVERY'
      ORDER BY stop_seq NULLS LAST, picked_up_at, id`,
    [riderId],
  );
  return rows as {
    id: string; trip_id: string | null; stop_seq: number | null; delivery_lat: number | null; delivery_lng: number | null;
  }[];
}

/** The store's location, where every route starts. */
export async function storeCoords(db: Queryable, storeId: number | null) {
  const { rows } = await db.query('SELECT lat, lng FROM stores WHERE id = $1', [storeId]);
  return rows[0] as { lat: number | null; lng: number | null } | undefined;
}

export async function insertTrip(db: Queryable, storeId: number, riderId: number): Promise<string> {
  const { rows } = await db.query('INSERT INTO delivery_trips (store_id, rider_id) VALUES ($1, $2) RETURNING id', [
    storeId, riderId,
  ]);
  return rows[0].id;
}

/** Puts `orderIds` on `tripId` in this order: stop 1 is the first id. */
export async function renumber(db: Queryable, orderIds: number[], tripId: string) {
  await db.query(
    `UPDATE orders o SET trip_id = $2, stop_seq = v.seq::int
       FROM unnest($1::bigint[]) WITH ORDINALITY AS v(id, seq)
      WHERE o.id = v.id`,
    [orderIds, tripId],
  );
}

/** Ends the trip once its rider has no orders left on the bike. */
export async function closeIfEmpty(db: Queryable, tripId: string | null) {
  await db.query(
    `UPDATE delivery_trips SET ended_at = now()
      WHERE id = $1 AND ended_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM orders WHERE trip_id = $1 AND status = 'OUT_FOR_DELIVERY')`,
    [tripId],
  );
}
