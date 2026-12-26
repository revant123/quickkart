import { pool } from '../database/pool.js';

// Riders are users with role 'rider' and a store_id (each works for ONE store).

/** Every rider (or one store's) with their store, deliveries on the way and delivered today. */
export async function listWithStats(storeId: number | null = null) {
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.email, u.store_id, s.name AS store_name,
            count(o.id) FILTER (WHERE o.status = 'OUT_FOR_DELIVERY')::int AS on_the_way,
            count(o.id) FILTER (WHERE o.status = 'DELIVERED' AND o.delivered_at >= date_trunc('day', now()))::int AS delivered_today
       FROM users u
       JOIN stores s ON s.id = u.store_id
       LEFT JOIN orders o ON o.rider_id = u.id
      WHERE u.role = 'rider' AND ($1::bigint IS NULL OR u.store_id = $1)
      GROUP BY u.id, s.name
      ORDER BY s.name, u.name`,
    [storeId],
  );
  return rows;
}

/** Makes an existing non-admin user a rider for `storeId`. Undefined if no such user (or an admin). */
export async function makeRider(email: string, storeId: number) {
  const { rows } = await pool.query(
    `UPDATE users SET role = 'rider', store_id = $2 WHERE email = $1 AND role <> 'admin'
     RETURNING id, name, email, store_id`,
    [email, storeId],
  );
  return rows[0];
}

/** Back to customer, unless they're carrying an order right now. */
export async function demote(id: number) {
  const { rows } = await pool.query(
    `UPDATE users SET role = 'customer', store_id = NULL
      WHERE id = $1 AND role = 'rider'
        AND NOT EXISTS (SELECT 1 FROM orders WHERE rider_id = $1 AND status = 'OUT_FOR_DELIVERY')
      RETURNING id`,
    [id],
  );
  return rows.length > 0;
}
