import { pool, type Queryable } from '../database/pool.js';
import type { Role } from '../types/auth.js';

// ---------------------------------------------------------------------------
// REPOSITORY = the only layer that talks SQL. Each function is one query.
// Functions take `db` (the pool, or a client inside a transaction) so the
// service decides which statements run together in one transaction.
// ---------------------------------------------------------------------------

/** The fields of a user the browser may see (never the password hash). */
export const PUBLIC_USER = `id, email, name, role, store_id, phone,
  email_verified_at IS NOT NULL AS email_verified`;

export type PublicUser = {
  id: string; email: string; name: string; role: Role; store_id: string | null; phone: string | null;
  email_verified: boolean;
};

/** What the authenticate middleware needs on every request (one primary-key lookup). */
export async function findSessionUser(id: string) {
  const { rows } = await pool.query(
    'SELECT id, role, token_version, store_id, email_verified_at, is_demo FROM users WHERE id = $1',
    [id],
  );
  return rows[0] as
    | {
        id: string; role: Role; token_version: number; store_id: string | null;
        email_verified_at: Date | null; is_demo: boolean;
      }
    | undefined;
}

export async function insertUser(db: Queryable, u: { email: string; passwordHash: string; name: string; role: Role }) {
  const { rows } = await db.query(
    `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, $4)
     RETURNING ${PUBLIC_USER}, token_version`,
    [u.email, u.passwordHash, u.name, u.role],
  );
  return rows[0] as PublicUser & { token_version: number };
}

export async function findByEmailWithPassword(email: string) {
  const { rows } = await pool.query(
    `SELECT ${PUBLIC_USER}, token_version, password_hash FROM users WHERE email = $1`,
    [email],
  );
  return rows[0] as (PublicUser & { token_version: number; password_hash: string }) | undefined;
}

export async function findPublicById(id: number) {
  const { rows } = await pool.query(`SELECT ${PUBLIC_USER} FROM users WHERE id = $1`, [id]);
  return rows[0] as PublicUser;
}

export async function findContactByEmail(db: Queryable, email: string) {
  const { rows } = await db.query('SELECT id, email, name FROM users WHERE email = $1', [email]);
  return rows[0] as { id: string; email: string; name: string } | undefined;
}

/** Locks the user's row until the transaction ends (serialises "resend" and "add address"). */
export async function lockForUpdate(db: Queryable, id: number) {
  const { rows } = await db.query(
    'SELECT id, email, name, email_verified_at FROM users WHERE id = $1 FOR UPDATE',
    [id],
  );
  return rows[0] as { id: string; email: string; name: string; email_verified_at: Date | null };
}

/** Logs out every device: tokens carry the old version and stop working. */
export async function bumpTokenVersion(id: number) {
  await pool.query('UPDATE users SET token_version = token_version + 1 WHERE id = $1', [id]);
}

export async function markEmailVerified(db: Queryable, id: string) {
  const { rows } = await db.query(
    `UPDATE users SET email_verified_at = coalesce(email_verified_at, now()) WHERE id = $1
     RETURNING ${PUBLIC_USER}`,
    [id],
  );
  return rows[0] as PublicUser;
}

/** New password + log out everywhere. Opening the reset link also proves the email works. */
export async function resetPassword(db: Queryable, id: string, passwordHash: string) {
  await db.query(
    `UPDATE users SET password_hash = $2, token_version = token_version + 1,
            email_verified_at = coalesce(email_verified_at, now())
      WHERE id = $1`,
    [id, passwordHash],
  );
}

/** Start-up: accounts listed in ADMIN_EMAILS become admins. */
export async function promoteAdmins(emails: string[]) {
  await pool.query(`UPDATE users SET role = 'admin', store_id = NULL WHERE email = ANY($1) AND role <> 'admin'`, [
    emails,
  ]);
}

export async function existsByEmail(email: string) {
  const { rowCount } = await pool.query('SELECT 1 FROM users WHERE email = $1', [email]);
  return Boolean(rowCount);
}

export async function findRole(id: number) {
  const { rows } = await pool.query(`SELECT role FROM users WHERE id = $1`, [id]);
  return rows[0]?.role as Role | undefined;
}
