import { pool, type Queryable } from '../database/pool.js';

const STORE_FIELDS = 'id, name, city, pincode, address, lat, lng, radius_km, is_active';

/** Active stores, for the shop's store list. */
export async function listActive() {
  const { rows } = await pool.query(
    'SELECT id, name, city, pincode, address, lat, lng, radius_km FROM stores WHERE is_active ORDER BY name',
  );
  return rows;
}

export async function isActive(db: Queryable, storeId: number) {
  const { rowCount } = await db.query('SELECT 1 FROM stores WHERE id = $1 AND is_active', [storeId]);
  return rowCount !== 0;
}

/** Active or not: admins manage closed stores too. */
export async function exists(storeId: number) {
  const { rowCount } = await pool.query('SELECT 1 FROM stores WHERE id = $1', [storeId]);
  return rowCount !== 0;
}

/** Where demo logins land when no store was chosen: the first in the shop's list. */
export async function firstActiveId(): Promise<number | undefined> {
  const { rows } = await pool.query('SELECT id FROM stores WHERE is_active ORDER BY name LIMIT 1');
  return rows[0] && Number(rows[0].id);
}

export async function listAllIds(): Promise<number[]> {
  const { rows } = await pool.query('SELECT id FROM stores');
  return rows.map((r) => Number(r.id));
}

/** Every store (or just one), open or closed, with how many products it stocks. */
export async function listWithProductCounts(storeId: number | null = null) {
  const { rows } = await pool.query(
    `SELECT s.id, s.name, s.city, s.pincode, s.address, s.lat, s.lng, s.radius_km, s.is_active,
            coalesce(inv.products, 0)::int AS products
       FROM stores s
       LEFT JOIN (SELECT store_id, count(*) AS products FROM store_inventory GROUP BY store_id) inv
              ON inv.store_id = s.id
      WHERE $1::bigint IS NULL OR s.id = $1
      ORDER BY s.city, s.name`,
    [storeId],
  );
  return rows;
}

export async function nameTaken(db: Queryable, name: string) {
  const taken = await db.query('SELECT 1 FROM stores WHERE lower(name) = lower($1)', [name]);
  return Boolean(taken.rowCount);
}

export async function insert(
  db: Queryable,
  s: { name: string; city: string; pincode: string; address: string; lat: number; lng: number; radiusKm: number },
) {
  const { rows } = await db.query(
    `INSERT INTO stores (name, city, pincode, address, lat, lng, radius_km)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING ${STORE_FIELDS}`,
    [s.name, s.city, s.pincode, s.address, s.lat, s.lng, s.radiusKm],
  );
  return rows[0];
}

export async function update(
  id: number,
  p: { name?: string; address?: string; radiusKm?: number; isActive?: boolean },
) {
  const { rows } = await pool.query(
    `UPDATE stores SET name = coalesce($2, name), address = coalesce($3, address),
            radius_km = coalesce($4, radius_km), is_active = coalesce($5, is_active)
      WHERE id = $1
      RETURNING ${STORE_FIELDS}`,
    [id, p.name ?? null, p.address ?? null, p.radiusKm ?? null, p.isActive ?? null],
  );
  return rows[0];
}

/** Gives a store its own selection of the catalogue (SQL function from migration 0007). */
export async function stockStore(db: Queryable, storeId: number | string): Promise<number> {
  const { rows } = await db.query('SELECT stock_store($1) AS n', [storeId]);
  return rows[0].n;
}

/** Active stores with no inventory yet (added by a migration to an existing database). */
export async function listUnstocked() {
  const { rows } = await pool.query(
    `SELECT s.id, s.name FROM stores s
      WHERE s.is_active
        AND EXISTS (SELECT 1 FROM products)
        AND NOT EXISTS (SELECT 1 FROM store_inventory si WHERE si.store_id = s.id)
      ORDER BY s.id`,
  );
  return rows as { id: string; name: string }[];
}

/** What a rider's screen shows about their store. */
export async function findForRider(storeId: number | null) {
  const { rows } = await pool.query('SELECT id, name, address, lat, lng FROM stores WHERE id = $1', [storeId]);
  return rows[0];
}

// ---- Geography (km_between() is the haversine SQL function from migration 0004) ----

export type NearestStore = {
  id: string; name: string; city: string; pincode: string; address: string | null;
  distance_km: number; radius_km: number; delivers: boolean;
};

/** Stores ordered by distance from a point, each marked with whether it delivers there. */
export async function listByDistance(db: Queryable, p: { lat: number; lng: number }): Promise<NearestStore[]> {
  const { rows } = await db.query(
    `SELECT id, name, city, pincode, address, radius_km,
            round(km_between(lat, lng, $1, $2)::numeric, 1)::float8 AS distance_km,
            km_between(lat, lng, $1, $2) <= radius_km AS delivers
       FROM stores
      WHERE is_active AND lat IS NOT NULL
      ORDER BY km_between(lat, lng, $1, $2)`,
    [p.lat, p.lng],
  );
  return rows;
}

/** Does `storeId` deliver to point `p`? A store without a location (old data) accepts every address. */
export async function deliveryCheck(db: Queryable, storeId: number, p: { lat: number; lng: number }) {
  const { rows } = await db.query(
    `SELECT lat IS NULL OR km_between(lat, lng, $2, $3) <= radius_km AS ok,
            round(km_between(lat, lng, $2, $3)::numeric, 1)::float8 AS distance_km, radius_km
       FROM stores WHERE id = $1`,
    [storeId, p.lat, p.lng],
  );
  return rows[0] as { ok: boolean; distance_km: number; radius_km: number } | undefined;
}
