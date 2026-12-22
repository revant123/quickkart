import { pool, type Queryable } from '../database/pool.js';

// idempotency_keys: one row per (customer, Idempotency-Key header), saved in the
// SAME transaction as the order it created.

/**
 * Claims the key. If another request with the same key is running right now, this
 * INSERT WAITS for it to finish (unique index), then sees the conflict.
 * Returns false when the key was already used.
 */
export async function claim(db: Queryable, userId: number, key: string, requestHash: string) {
  const r = await db.query(
    `INSERT INTO idempotency_keys (user_id, key, request_hash)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id, key) DO NOTHING`,
    [userId, key, requestHash],
  );
  return r.rowCount !== 0;
}

export async function find(db: Queryable, userId: number, key: string) {
  const { rows } = await db.query(
    `SELECT request_hash, response_code, response_body
       FROM idempotency_keys WHERE user_id = $1 AND key = $2`,
    [userId, key],
  );
  return rows[0] as { request_hash: string; response_code: number; response_body: any };
}

export async function saveResponse(db: Queryable, userId: number, key: string, status: number, body: unknown) {
  await db.query(
    `UPDATE idempotency_keys SET response_code = $3, response_body = $4
      WHERE user_id = $1 AND key = $2`,
    [userId, key, status, body],
  );
}

/** Deletes up to 5,000 keys older than 24 hours. Returns how many went. */
export async function deleteOldBatch(): Promise<number> {
  const { rowCount } = await pool.query(
    `DELETE FROM idempotency_keys
      WHERE ctid IN (SELECT ctid FROM idempotency_keys
                      WHERE created_at < now() - interval '24 hours' LIMIT 5000)`,
  );
  return rowCount ?? 0;
}
