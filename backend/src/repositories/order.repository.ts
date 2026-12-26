import { pool, type Queryable } from '../database/pool.js';

// orders and order_items.

/**
 * Orders with their items folded into one JSON array (json_agg), so the API
 * returns each order with its items in ONE query instead of 1 + N queries.
 * GROUP BY o.id lets us select every orders column because id is its primary key.
 */
const ORDER_SELECT = `
  SELECT o.id, o.status, o.total_paise, o.address, o.phone, o.created_at,
         o.store_id, s.name AS store_name,
         o.payment_method, o.payment_status, o.payment_expires_at,
         o.picked_up_at, o.delivered_at, r.name AS rider_name,
         ds.starts_at AS slot_start, ds.ends_at AS slot_end,
         json_agg(json_build_object(
           'productId', oi.product_id, 'name', p.name, 'unit', p.unit,
           'quantity', oi.quantity, 'unitPricePaise', oi.unit_price_paise)
           ORDER BY p.name) AS items
    FROM orders o
    JOIN stores s          ON s.id = o.store_id
    JOIN delivery_slots ds ON ds.id = o.slot_id
    JOIN order_items oi    ON oi.order_id = o.id
    JOIN products p        ON p.id = oi.product_id
    LEFT JOIN users r      ON r.id = o.rider_id`;

const ORDER_GROUP = `GROUP BY o.id, s.name, ds.starts_at, ds.ends_at, r.name`;

/** A customer's most recent orders (uses index idx_orders_user_time). */
export async function listForUser(userId: number) {
  const { rows } = await pool.query(
    `${ORDER_SELECT}
     WHERE o.user_id = $1
     ${ORDER_GROUP}
     ORDER BY o.created_at DESC, o.id DESC
     LIMIT 50`,
    [userId],
  );
  return rows;
}

/** One order with its items. With userId, only if it belongs to that user. */
export async function findWithItems(orderId: number, userId?: number) {
  const { rows } = await pool.query(
    `${ORDER_SELECT}
     WHERE o.id = $1 AND ($2::bigint IS NULL OR o.user_id = $2)
     ${ORDER_GROUP}`,
    [orderId, userId ?? null],
  );
  return rows[0];
}

export type NewOrder = {
  userId: number; storeId: number; slotId: number; totalPaise: number;
  address: string; addressId: number | null; phone: string | null; lat: number | null; lng: number | null;
  paymentMethod: 'cod' | 'online'; status: string; paymentStatus: string; paymentExpiryMinutes: number;
};

/** Online orders get a payment deadline; cash orders don't. */
export async function insert(db: Queryable, o: NewOrder) {
  const { rows } = await db.query(
    `INSERT INTO orders (user_id, store_id, slot_id, total_paise, address, address_id, phone,
                         delivery_lat, delivery_lng, payment_method, status, payment_status,
                         payment_expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12,
             CASE WHEN $10 = 'online' THEN now() + make_interval(mins => $13) END)
     RETURNING id, status, total_paise, payment_method, payment_expires_at`,
    [o.userId, o.storeId, o.slotId, o.totalPaise, o.address, o.addressId, o.phone, o.lat, o.lng,
      o.paymentMethod, o.status, o.paymentStatus, o.paymentExpiryMinutes],
  );
  return rows[0] as {
    id: string; status: string; total_paise: number; payment_method: 'cod' | 'online'; payment_expires_at: Date | null;
  };
}

export async function insertItem(db: Queryable, orderId: string, l: { productId: number; quantity: number; unitPrice: number }) {
  await db.query(
    `INSERT INTO order_items (order_id, product_id, quantity, unit_price_paise)
     VALUES ($1, $2, $3, $4)`,
    [orderId, l.productId, l.quantity, l.unitPrice],
  );
}

/** Lines in productId order: the same lock order as checkout (no deadlocks). */
export async function listItems(db: Queryable, orderId: string) {
  const { rows } = await db.query(
    'SELECT product_id, quantity FROM order_items WHERE order_id = $1 ORDER BY product_id',
    [orderId],
  );
  return rows as { product_id: string; quantity: number }[];
}

/**
 * Cancels the order if its status is one of `fromStatuses` (and, when `onlyIfExpired`,
 * its payment deadline has passed). Money: paid -> refund_pending, pending -> failed.
 * The UPDATE locks the row, so of two concurrent cancels only one matches.
 */
export async function cancel(
  db: Queryable,
  orderId: number,
  f: { userId: number | null; fromStatuses: string[]; onlyIfExpired: boolean },
) {
  const { rows } = await db.query(
    `UPDATE orders SET status = 'CANCELLED',
            payment_status = CASE payment_status WHEN 'paid' THEN 'refund_pending'
                                                 WHEN 'pending' THEN 'failed'
                                                 ELSE payment_status END
      WHERE id = $1 AND ($2::bigint IS NULL OR user_id = $2)
        AND status = ANY($3::text[])
        AND (NOT $4 OR payment_expires_at < now())
      RETURNING id, store_id, slot_id, user_id, payment_status, total_paise`,
    [orderId, f.userId, f.fromStatuses, f.onlyIfExpired],
  );
  return rows[0] as
    | { id: string; store_id: string; slot_id: string; user_id: string; payment_status: string; total_paise: number }
    | undefined;
}

/** The current status, to explain why a conditional UPDATE matched nothing. */
export async function findStatus(db: Queryable, orderId: number, f: { userId?: number | null; storeId?: number | null; riderId?: number } = {}) {
  const { rows } = await db.query(
    `SELECT status, rider_id FROM orders
      WHERE id = $1 AND ($2::bigint IS NULL OR user_id = $2)
        AND ($3::bigint IS NULL OR store_id = $3)
        AND ($4::bigint IS NULL OR rider_id = $4)`,
    [orderId, f.userId ?? null, f.storeId ?? null, f.riderId ?? null],
  );
  return rows[0] as { status: string; rider_id: string | null } | undefined;
}

export async function findSummary(orderId: number) {
  const { rows } = await pool.query('SELECT id, status, payment_status FROM orders WHERE id = $1', [orderId]);
  return rows[0] as { id: string; status: string; payment_status: string };
}

// ---- Status changes (each one a conditional UPDATE: the state machine is in the WHERE) ----

/**
 * Admin status change. Only from the allowed previous states; stamps pickup and
 * delivery times; a delivered cash order is paid (the rider collected the cash).
 */
export async function transition(db: Queryable, orderId: number, next: string, allowedFrom: string[]) {
  const { rows } = await db.query(
    `UPDATE orders SET status = $2,
            picked_up_at = CASE WHEN $2 = 'OUT_FOR_DELIVERY' THEN now() ELSE picked_up_at END,
            delivered_at = CASE WHEN $2 = 'DELIVERED' THEN now() ELSE delivered_at END,
            payment_status = CASE WHEN $2 = 'DELIVERED' AND payment_method = 'cod' THEN 'paid'
                                  ELSE payment_status END
      WHERE id = $1 AND status = ANY($3::text[])
      RETURNING id, status, store_id, user_id`,
    [orderId, next, allowedFrom],
  );
  return rows[0] as { id: string; status: string; store_id: string; user_id: string } | undefined;
}

/** A rider takes a packed order. Of several riders tapping at once, exactly one matches. */
export async function pickUp(db: Queryable, orderId: number, riderId: number, storeId: number | null) {
  const { rows } = await db.query(
    `UPDATE orders SET status = 'OUT_FOR_DELIVERY', rider_id = $2, picked_up_at = now()
      WHERE id = $1 AND store_id = $3 AND status = 'PACKED' AND rider_id IS NULL
      RETURNING id, store_id, user_id`,
    [orderId, riderId, storeId],
  );
  return rows[0] as { id: string; store_id: string; user_id: string } | undefined;
}

/** The rider hands it over. Cash on delivery: handing over means the cash was collected. */
export async function deliverByRider(db: Queryable, orderId: number, riderId: number) {
  const { rows } = await db.query(
    `UPDATE orders SET status = 'DELIVERED', delivered_at = now(),
            payment_status = CASE WHEN payment_method = 'cod' THEN 'paid' ELSE payment_status END
      WHERE id = $1 AND rider_id = $2 AND status = 'OUT_FOR_DELIVERY'
      RETURNING id, store_id, user_id, trip_id`,
    [orderId, riderId],
  );
  return rows[0] as { id: string; store_id: string; user_id: string; trip_id: string | null } | undefined;
}

// ---- Payments ---------------------------------------------------------------

export type PayableOrder = {
  id: string; user_id: string; status: string; payment_method: string; payment_status: string;
  total_paise: number; payment_expires_at: Date | null; email: string; name: string; phone: string | null;
};

/** One of the customer's orders, with what the payment window prefills. */
export async function findForPayment(orderId: number, userId: number) {
  const { rows } = await pool.query(
    `SELECT o.id, o.user_id, o.status, o.payment_method, o.payment_status, o.total_paise,
            o.payment_expires_at, u.email, u.name, o.phone
       FROM orders o JOIN users u ON u.id = o.user_id
      WHERE o.id = $1 AND o.user_id = $2`,
    [orderId, userId],
  );
  return rows[0] as PayableOrder | undefined;
}

/** PENDING_PAYMENT -> PLACED once the money arrived. Undefined if it was cancelled first. */
export async function markPaid(db: Queryable, orderId: string) {
  const placed = await db.query(
    `UPDATE orders SET status = 'PLACED', payment_status = 'paid', payment_expires_at = NULL
      WHERE id = $1 AND status = 'PENDING_PAYMENT'
      RETURNING id, store_id, user_id`,
    [orderId],
  );
  return placed.rows[0] as { id: string; store_id: string; user_id: string } | undefined;
}

/** Money arrived for an order that was already cancelled: it must be refunded. */
export async function markRefundPendingIfCancelled(db: Queryable, orderId: string) {
  await db.query(`UPDATE orders SET payment_status = 'refund_pending' WHERE id = $1 AND status = 'CANCELLED'`, [
    orderId,
  ]);
}

export async function markRefunded(db: Queryable, orderId: string) {
  await db.query(`UPDATE orders SET payment_status = 'refunded' WHERE id = $1`, [orderId]);
}

/** Online orders whose payment deadline has passed (oldest first). */
export async function listExpiredUnpaidIds(): Promise<number[]> {
  const { rows } = await pool.query(
    `SELECT id FROM orders WHERE status = 'PENDING_PAYMENT' AND payment_expires_at < now()
      ORDER BY payment_expires_at LIMIT 100`,
  );
  return rows.map((r) => Number(r.id));
}

// ---- Admin and rider views --------------------------------------------------

/** Uses index idx_orders_store_status. */
export async function adminList(f: { storeId?: number; status?: string }) {
  const { rows } = await pool.query(
    `SELECT o.id, o.status, o.total_paise, o.created_at, o.store_id, s.name AS store_name,
            u.email AS customer_email, ds.starts_at AS slot_start,
            o.payment_method, o.payment_status, r.name AS rider_name,
            (SELECT count(*)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count
       FROM orders o
       JOIN stores s          ON s.id = o.store_id
       JOIN users u           ON u.id = o.user_id
       JOIN delivery_slots ds ON ds.id = o.slot_id
       LEFT JOIN users r      ON r.id = o.rider_id
      WHERE ($1::bigint IS NULL OR o.store_id = $1)
        AND ($2::text   IS NULL OR o.status = $2)
      ORDER BY o.created_at DESC, o.id DESC
      LIMIT 100`,
    [f.storeId ?? null, f.status ?? null],
  );
  return rows;
}

const RIDER_ORDER = `
  SELECT o.id, o.status, o.total_paise, o.address, o.phone, o.delivery_lat, o.delivery_lng,
         o.payment_method, o.payment_status, o.picked_up_at, o.created_at, o.trip_id, o.stop_seq,
         ds.starts_at AS slot_start, ds.ends_at AS slot_end, u.name AS customer_name,
         (SELECT coalesce(sum(quantity), 0)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count
    FROM orders o
    JOIN delivery_slots ds ON ds.id = o.slot_id
    JOIN users u ON u.id = o.user_id`;

/** Packed orders at the store that no rider has taken yet. */
export async function listReadyForPickup(storeId: number | null) {
  const { rows } = await pool.query(
    `${RIDER_ORDER} WHERE o.store_id = $1 AND o.status = 'PACKED' AND o.rider_id IS NULL
      ORDER BY ds.starts_at, o.id LIMIT 50`,
    [storeId],
  );
  return rows;
}

/** Orders on this rider's bike right now, in drop-off order. */
export async function listOutWithRider(riderId: number) {
  const { rows } = await pool.query(
    `${RIDER_ORDER} WHERE o.rider_id = $1 AND o.status = 'OUT_FOR_DELIVERY'
      ORDER BY o.stop_seq NULLS LAST, o.picked_up_at, o.id`,
    [riderId],
  );
  return rows;
}
