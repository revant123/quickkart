import { pool, type Queryable } from '../database/pool.js';

const ADDRESS_FIELDS = 'id, label, line1, line2, city, pincode, phone, lat, lng, precise, is_default';

export type AddressRow = {
  id: string; label: string; line1: string; line2: string | null; city: string; pincode: string;
  phone: string; lat: number; lng: number; precise: boolean; is_default: boolean;
};

/** A customer's addresses, default first. */
export async function listForUser(userId: number) {
  const { rows } = await pool.query(
    `SELECT ${ADDRESS_FIELDS} FROM addresses WHERE user_id = $1 ORDER BY is_default DESC, id DESC`,
    [userId],
  );
  return rows as AddressRow[];
}

export async function countForUser(db: Queryable, userId: number): Promise<number> {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM addresses WHERE user_id = $1', [userId]);
  return rows[0].n;
}

export async function clearDefault(db: Queryable, userId: number) {
  await db.query('UPDATE addresses SET is_default = false WHERE user_id = $1', [userId]);
}

export async function insert(db: Queryable, userId: number, a: Omit<AddressRow, 'id'>) {
  const { rows } = await db.query(
    `INSERT INTO addresses (user_id, label, line1, line2, city, pincode, phone, lat, lng, precise, is_default)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING ${ADDRESS_FIELDS}`,
    [userId, a.label, a.line1, a.line2, a.city, a.pincode, a.phone, a.lat, a.lng, a.precise, a.is_default],
  );
  return rows[0] as AddressRow;
}

/** Locks one of the customer's addresses for editing. Undefined if it isn't theirs. */
export async function lockOwn(db: Queryable, id: number, userId: number) {
  const { rows } = await db.query('SELECT * FROM addresses WHERE id = $1 AND user_id = $2 FOR UPDATE', [id, userId]);
  return rows[0] as AddressRow | undefined;
}

export async function update(db: Queryable, id: number, userId: number, a: Omit<AddressRow, 'id'>) {
  const { rows } = await db.query(
    `UPDATE addresses SET label = $3, line1 = $4, line2 = $5, city = $6, pincode = $7, phone = $8,
            lat = $9, lng = $10, precise = $11, is_default = $12
      WHERE id = $1 AND user_id = $2
      RETURNING ${ADDRESS_FIELDS}`,
    [id, userId, a.label, a.line1, a.line2, a.city, a.pincode, a.phone, a.lat, a.lng, a.precise, a.is_default],
  );
  return rows[0] as AddressRow;
}

/** Returns whether the deleted address was the default, or undefined if it wasn't theirs. */
export async function deleteOwn(db: Queryable, id: number, userId: number) {
  const { rows } = await db.query('DELETE FROM addresses WHERE id = $1 AND user_id = $2 RETURNING is_default', [
    id, userId,
  ]);
  return rows[0] as { is_default: boolean } | undefined;
}

/** Makes the newest remaining address the default. */
export async function promoteNewestToDefault(db: Queryable, userId: number) {
  await db.query(
    `UPDATE addresses SET is_default = true
      WHERE id = (SELECT id FROM addresses WHERE user_id = $1 ORDER BY id DESC LIMIT 1)`,
    [userId],
  );
}

/** The parts of a saved address an order copies. */
export async function findForDelivery(db: Queryable, id: number, userId: number) {
  const { rows } = await db.query(
    'SELECT line1, line2, city, pincode, phone, lat, lng FROM addresses WHERE id = $1 AND user_id = $2',
    [id, userId],
  );
  return rows[0] as
    | { line1: string; line2: string | null; city: string; pincode: string; phone: string; lat: number; lng: number }
    | undefined;
}
