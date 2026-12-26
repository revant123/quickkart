import { pool, type Queryable } from '../database/pool.js';
import type { Role } from '../types/auth.js';
import { PUBLIC_USER, type PublicUser } from './user.repository.js';

// Demo accounts (users.is_demo): the people behind the "instant login" buttons.

export type StoreStaffing = {
  id: string; name: string; city: string; pincode: string; address: string | null;
  lat: number | null; lng: number | null; radius_km: number;
  customers: number; admins: number; riders: number;
};

/** One demo-account creator at a time, until the transaction ends. */
export async function lockCreation(db: Queryable) {
  await db.query('SELECT pg_advisory_xact_lock(7310003)');
}

/** Stores with fewer demo people than `want`, and how many of each they have now. */
export async function listUnderstaffed(
  db: Queryable, want: Record<Role, number>, storeId: number | null,
): Promise<StoreStaffing[]> {
  const { rows } = await db.query(
    `SELECT * FROM (
       SELECT s.id, s.name, s.city, s.pincode, s.address, s.lat, s.lng, s.radius_km,
              count(u.id) FILTER (WHERE u.role = 'customer')::int AS customers,
              count(u.id) FILTER (WHERE u.role = 'admin')::int    AS admins,
              count(u.id) FILTER (WHERE u.role = 'rider')::int    AS riders
         FROM stores s
         LEFT JOIN users u ON u.store_id = s.id AND u.is_demo
        WHERE $4::bigint IS NULL OR s.id = $4
        GROUP BY s.id) t
      WHERE customers < $1 OR admins < $2 OR riders < $3
      ORDER BY id`,
    [want.customer, want.admin, want.rider, storeId],
  );
  return rows;
}

export type NewDemoUser = { email: string; name: string; role: Role; storeId: string; phone: string };

/** Adds them all in one statement. Their email counts as confirmed, so they can order at once. */
export async function insertUsers(db: Queryable, users: NewDemoUser[], passwordHash: string) {
  const { rows } = await db.query(
    `INSERT INTO users (email, name, role, store_id, phone, password_hash, is_demo, email_verified_at)
     SELECT email, name, role, store_id, phone, $6, true, now()
       FROM unnest($1::text[], $2::text[], $3::text[], $4::bigint[], $5::text[])
            AS t(email, name, role, store_id, phone)
     ON CONFLICT (email) DO NOTHING
     RETURNING id, email`,
    [
      users.map((u) => u.email), users.map((u) => u.name), users.map((u) => u.role),
      users.map((u) => u.storeId), users.map((u) => u.phone), passwordHash,
    ],
  );
  return rows as { id: string; email: string }[];
}

/**
 * A demo account with this role at this store: `preferId` if it is one, otherwise a
 * random one. Only is_demo rows can ever match.
 */
export async function pick(role: Role, storeId: number, preferId: number | null) {
  const { rows } = await pool.query(
    `SELECT ${PUBLIC_USER}, token_version FROM users
      WHERE is_demo AND role = $1 AND store_id = $2
      ORDER BY (id = $3) DESC NULLS LAST, random() LIMIT 1`,
    [role, storeId, preferId],
  );
  return rows[0] as (PublicUser & { token_version: number }) | undefined;
}
