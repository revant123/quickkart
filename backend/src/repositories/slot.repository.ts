import { pool, type Queryable } from '../database/pool.js';

// delivery_slots: 30-minute windows per store, each with a capacity.

/** Upcoming slots that still have room. */
export async function listOpen(storeId: number) {
  const { rows } = await pool.query(
    `SELECT id, starts_at, ends_at, capacity - booked AS free
       FROM delivery_slots
      WHERE store_id = $1 AND starts_at > now() AND booked < capacity
      ORDER BY starts_at
      LIMIT 12`,
    [storeId],
  );
  return rows;
}

/**
 * Books one place, capacity-safe: check and write in ONE statement. The UPDATE
 * locks the slot row; a concurrent checkout waits, then PostgreSQL re-checks
 * "booked < capacity" against the NEW value. A full slot can never be overbooked.
 * Returns null when the slot is full, past, or not this store's.
 */
export async function reserve(db: Queryable, slotId: number, storeId: number) {
  const slot = await db.query(
    `UPDATE delivery_slots SET booked = booked + 1
      WHERE id = $1 AND store_id = $2 AND booked < capacity AND starts_at > now()
      RETURNING id, capacity - booked AS free`,
    [slotId, storeId],
  );
  return (slot.rows[0] as { id: string; free: number } | undefined) ?? null;
}

/** Gives a place back (a cancelled order). Returns how many places are free now. */
export async function release(db: Queryable, slotId: number | string): Promise<number> {
  const slot = await db.query(
    'UPDATE delivery_slots SET booked = booked - 1 WHERE id = $1 RETURNING capacity - booked AS free',
    [slotId],
  );
  return slot.rows[0].free;
}

/** Throws unique_violation (23505) if the store already has a slot at that time. */
export async function insert(storeId: number, s: { startsAt: Date; durationMinutes: number; capacity: number }) {
  const { rows } = await pool.query(
    `INSERT INTO delivery_slots (store_id, starts_at, ends_at, capacity)
     VALUES ($1, $2, $2::timestamptz + make_interval(mins => $3), $4)
     RETURNING id, store_id, starts_at, ends_at, capacity, booked`,
    [storeId, s.startsAt, s.durationMinutes, s.capacity],
  );
  return rows[0];
}

/**
 * Opens 30-minute delivery slots for the next 2 days (capacity 5, the sample data's
 * pattern) at every active store, or just `storeId`. Existing slots are left alone
 * (ON CONFLICT on store + start time). Returns how many were opened.
 */
export async function openForNextTwoDays(db: Queryable, storeId?: number): Promise<number> {
  const { rowCount } = await db.query(
    `INSERT INTO delivery_slots (store_id, starts_at, ends_at, capacity)
     SELECT s.id, t, t + interval '30 minutes', 5
       FROM stores s,
            generate_series(date_trunc('hour', now()) + interval '1 hour',
                            date_trunc('hour', now()) + interval '2 days',
                            interval '30 minutes') AS t
      WHERE s.is_active AND ($1::bigint IS NULL OR s.id = $1)
     ON CONFLICT (store_id, starts_at) DO NOTHING`,
    [storeId ?? null],
  );
  return rowCount ?? 0;
}
