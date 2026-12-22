import type { Queryable } from '../database/pool.js';

export type TokenPurpose = 'verify_email' | 'reset_password';

/** Cancels any older unused token for the same purpose. */
export async function cancelUnused(db: Queryable, userId: number | string, purpose: TokenPurpose) {
  await db.query(
    `UPDATE user_tokens SET used_at = now() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL`,
    [userId, purpose],
  );
}

export async function insert(db: Queryable, userId: number | string, purpose: TokenPurpose, tokenHash: string, lifetime: string) {
  await db.query(
    `INSERT INTO user_tokens (user_id, purpose, token_hash, expires_at)
     VALUES ($1, $2, $3, now() + $4::interval)`,
    [userId, purpose, tokenHash, lifetime],
  );
}

/**
 * Uses up a token: returns its user id, or null if it's unknown, expired or used.
 * ONE conditional UPDATE, so two clicks on the same link can't both succeed.
 */
export async function consume(db: Queryable, tokenHash: string, purpose: TokenPurpose): Promise<string | null> {
  const { rows } = await db.query(
    `UPDATE user_tokens SET used_at = now()
      WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > now()
      RETURNING user_id`,
    [tokenHash, purpose],
  );
  return rows[0]?.user_id ?? null;
}
