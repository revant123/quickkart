import { pool } from '../database/pool.js';

// Read-only aggregates for the admin dashboard. Cancelled orders never count.

/** Revenue and order count per store per day. */
export async function salesByStoreAndDay(from: Date, to: Date, storeId: number | null) {
  const { rows } = await pool.query(
    `SELECT s.id AS store_id, s.name AS store,
            date_trunc('day', o.created_at) AS day,
            count(*)::int AS orders,
            sum(o.total_paise)::float8 AS revenue_paise
       FROM orders o
       JOIN stores s ON s.id = o.store_id
      WHERE o.status <> 'CANCELLED' AND o.created_at >= $1 AND o.created_at < $2
        AND ($3::bigint IS NULL OR o.store_id = $3)
      GROUP BY s.id, s.name, day
      ORDER BY day DESC, revenue_paise DESC`,
    [from, to, storeId],
  );
  return rows;
}

/** The 10 best sellers by units at one store over the last `days` days. */
export async function topProducts(storeId: number, days: number) {
  const { rows } = await pool.query(
    `SELECT p.id AS product_id, p.name,
            sum(oi.quantity)::int AS units_sold,
            sum(oi.quantity * oi.unit_price_paise)::float8 AS revenue_paise
       FROM order_items oi
       JOIN orders o   ON o.id = oi.order_id
       JOIN products p ON p.id = oi.product_id
      WHERE o.store_id = $1 AND o.status <> 'CANCELLED'
        AND o.created_at >= now() - make_interval(days => $2)
      GROUP BY p.id, p.name
      ORDER BY units_sold DESC, p.name
      LIMIT 10`,
    [storeId, days],
  );
  return rows;
}

/** Booked vs capacity for the store's slots in the next 24 hours. */
export async function slotUtilisation(storeId: number) {
  const { rows } = await pool.query(
    `SELECT id, starts_at, ends_at, capacity, booked,
            round(booked * 100.0 / capacity)::int AS utilisation_pct
       FROM delivery_slots
      WHERE store_id = $1 AND starts_at > now() AND starts_at < now() + interval '24 hours'
      ORDER BY starts_at`,
    [storeId],
  );
  return rows;
}
