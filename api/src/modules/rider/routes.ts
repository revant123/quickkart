import { Router } from 'express';
import { z } from 'zod';
import { pool, withTransaction } from '../../db.js';
import { HttpError } from '../../errors.js';
import { notifyLive, openStream } from '../../live.js';
import { notifyOrder } from '../../notifications/outbox.js';
import {
  DETOUR_TOLERANCE_MIN, TRIP_MAX_ORDERS, planInsertion, type JoinResult, type Point,
} from './batching.js';

// ---------------------------------------------------------------------------
// Delivery riders. Each rider works for ONE store (users.store_id). Mounted
// behind requireAuth + requireRole('rider').
//
//   PACKED (no rider) --pick up--> OUT_FOR_DELIVERY (this rider) --deliver--> DELIVERED
//
// Batching: a rider can carry up to TRIP_MAX_ORDERS orders on one trip. A pickup
// joins the trip only if the new drop-off adds at most DETOUR_TOLERANCE_MIN minutes
// of travel (rider/batching.ts). A rider with an empty bike always gets the order.
// A rider whose order does not fit gets 409 not_on_the_way, and the order stays
// packed for another rider.
//
// Picking up is a race: several riders see the same packed order and tap
// "Pick up" together. The rider's own row is locked first, so one rider's pickups
// run one at a time (the trip check and the update cannot interleave). Between
// riders, the conditional UPDATE decides: "... WHERE status = 'PACKED' AND
// rider_id IS NULL". The first UPDATE wins; the others match nothing and get 409.
// ---------------------------------------------------------------------------

export const riderRouter = Router();

const pointOf = (lat: unknown, lng: unknown): Point | null =>
  typeof lat === 'number' && typeof lng === 'number' ? { lat, lng } : null;

/** The rider app's view of a join check. */
function joinSummary(plan: JoinResult) {
  return plan.ok
    ? { ok: true, detour_min: plan.detourMin }
    : { ok: false, reason: plan.reason, detour_min: plan.detourMin ?? null };
}
const Id = z.coerce.number().int().positive();

const RIDER_ORDER = `
  SELECT o.id, o.status, o.total_paise, o.address, o.phone, o.delivery_lat, o.delivery_lng,
         o.payment_method, o.payment_status, o.picked_up_at, o.created_at,
         o.trip_id, o.stop_seq,
         ds.starts_at AS slot_start, ds.ends_at AS slot_end, u.name AS customer_name,
         (SELECT coalesce(sum(quantity), 0)::int FROM order_items oi WHERE oi.order_id = o.id) AS item_count
    FROM orders o
    JOIN delivery_slots ds ON ds.id = o.slot_id
    JOIN users u ON u.id = o.user_id`;

// GET /api/rider/orders -> { ready: packed orders nobody has taken (each with a
//   `join` check against my bike), mine: on my bike now, in drop-off order }
riderRouter.get('/orders', async (req, res) => {
  const me = req.user!;
  const [ready, mine, store] = await Promise.all([
    pool.query(
      `${RIDER_ORDER} WHERE o.store_id = $1 AND o.status = 'PACKED' AND o.rider_id IS NULL
        ORDER BY ds.starts_at, o.id LIMIT 50`,
      [me.storeId],
    ),
    pool.query(
      `${RIDER_ORDER} WHERE o.rider_id = $1 AND o.status = 'OUT_FOR_DELIVERY'
        ORDER BY o.stop_seq NULLS LAST, o.picked_up_at, o.id`,
      [me.id],
    ),
    pool.query('SELECT id, name, address, lat, lng FROM stores WHERE id = $1', [me.storeId]),
  ]);
  const storePoint = pointOf(store.rows[0]?.lat, store.rows[0]?.lng);
  const onBike = mine.rows.map((o) => pointOf(o.delivery_lat, o.delivery_lng));
  res.json({
    store: store.rows[0],
    limits: { max_orders: TRIP_MAX_ORDERS, detour_min: DETOUR_TOLERANCE_MIN },
    ready: ready.rows.map((o) => ({
      ...o,
      join: joinSummary(planInsertion(storePoint, onBike, pointOf(o.delivery_lat, o.delivery_lng))),
    })),
    mine: mine.rows,
  });
});

// GET /api/rider/live -> Server-Sent Events: order changes at my store
riderRouter.get('/live', (req, res) => {
  const storeId = req.user!.storeId;
  openStream(req, res, (e) =>
    e.type === 'order' && e.storeId === storeId
      ? { event: 'order', data: { orderId: e.orderId, status: e.status } }
      : null,
  );
});

// POST /api/rider/orders/:id/pickup
//   200 picked up (joins my trip, or starts one)
//   404 order_not_found (another store, or no such order)
//   409 already_taken | not_ready (the order is not packed, or someone else has it)
//   409 trip_full (I already carry TRIP_MAX_ORDERS orders)
//   409 not_on_the_way (the drop-off would add more than DETOUR_TOLERANCE_MIN minutes)
riderRouter.post('/orders/:id/pickup', async (req, res) => {
  const orderId = Id.parse(req.params.id);
  const me = req.user!;
  const row = await withTransaction(async (db) => {
    // Serialise this rider's pickups and drop-offs: the trip check below must see the
    // bike as it is, with no other pickup of this rider in between
    await db.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [me.id]);

    const { rows: candRows } = await db.query(
      `SELECT id, store_id, status, rider_id, delivery_lat, delivery_lng
         FROM orders WHERE id = $1 FOR UPDATE`,
      [orderId],
    );
    const cand = candRows[0];
    if (!cand || Number(cand.store_id) !== Number(me.storeId) || cand.status !== 'PACKED' || cand.rider_id) {
      return null; // the caller works out which error to send
    }

    // What is already on the bike, in drop-off order, and where the store is
    const { rows: onBike } = await db.query(
      `SELECT id, trip_id, stop_seq, delivery_lat, delivery_lng FROM orders
        WHERE rider_id = $1 AND status = 'OUT_FOR_DELIVERY'
        ORDER BY stop_seq NULLS LAST, picked_up_at, id`,
      [me.id],
    );
    const { rows: storeRows } = await db.query('SELECT lat, lng FROM stores WHERE id = $1', [me.storeId]);

    const plan = planInsertion(
      pointOf(storeRows[0]?.lat, storeRows[0]?.lng),
      onBike.map((o) => pointOf(o.delivery_lat, o.delivery_lng)),
      pointOf(cand.delivery_lat, cand.delivery_lng),
    );
    if (!plan.ok) {
      throw new HttpError(409, plan.reason, {
        detour_min: plan.detourMin ?? null, limit_min: DETOUR_TOLERANCE_MIN, max_orders: TRIP_MAX_ORDERS,
      });
    }

    // The conditional UPDATE is still the race decider against other riders
    const { rows } = await db.query(
      `UPDATE orders SET status = 'OUT_FOR_DELIVERY', rider_id = $2, picked_up_at = now()
        WHERE id = $1 AND store_id = $3 AND status = 'PACKED' AND rider_id IS NULL
        RETURNING id, store_id, user_id`,
      [orderId, me.id, me.storeId],
    );
    if (!rows[0]) return null;

    // Join the trip already on the bike, or start a new one when the bike is empty
    const tripId = onBike.find((o) => o.trip_id)?.trip_id
      ?? (await db.query('INSERT INTO delivery_trips (store_id, rider_id) VALUES ($1, $2) RETURNING id', [
        me.storeId, me.id,
      ])).rows[0].id;

    // Renumber the drop-offs: the new order goes at the position the check chose
    const route = onBike.map((o) => Number(o.id));
    route.splice(plan.position, 0, Number(orderId));
    await db.query(
      `UPDATE orders o SET trip_id = $2, stop_seq = v.seq::int
         FROM unnest($1::bigint[]) WITH ORDINALITY AS v(id, seq)
        WHERE o.id = v.id`,
      [route, tripId],
    );

    await notifyOrder(db, rows[0].id, 'order_out_for_delivery'); // email + SMS with the rider's name
    await notifyLive(db, {
      type: 'order', storeId: Number(rows[0].store_id), userId: Number(rows[0].user_id),
      orderId: Number(rows[0].id), status: 'OUT_FOR_DELIVERY',
    });
    return { ...rows[0], stop: plan.position + 1 };
  });
  if (!row) {
    const { rows } = await pool.query('SELECT status, rider_id FROM orders WHERE id = $1 AND store_id = $2', [
      orderId, me.storeId,
    ]);
    if (!rows[0]) throw new HttpError(404, 'order_not_found');
    throw new HttpError(409, rows[0].rider_id ? 'already_taken' : 'not_ready', { status: rows[0].status });
  }
  res.json({ id: String(row.id), status: 'OUT_FOR_DELIVERY', stop: row.stop });
});

// POST /api/rider/orders/:id/deliver -> 200 | 404 not mine | 409 not out for delivery
// Cash on delivery: handing over the order means the cash was collected, so it's paid.
// When the bike is empty again, the trip ends.
riderRouter.post('/orders/:id/deliver', async (req, res) => {
  const orderId = Id.parse(req.params.id);
  const me = req.user!;
  const row = await withTransaction(async (db) => {
    await db.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [me.id]); // same lock as pickup
    const { rows } = await db.query(
      `UPDATE orders SET status = 'DELIVERED', delivered_at = now(),
              payment_status = CASE WHEN payment_method = 'cod' THEN 'paid' ELSE payment_status END
        WHERE id = $1 AND rider_id = $2 AND status = 'OUT_FOR_DELIVERY'
        RETURNING id, store_id, user_id, trip_id`,
      [orderId, me.id],
    );
    if (!rows[0]) return null;
    await db.query(
      `UPDATE delivery_trips SET ended_at = now()
        WHERE id = $1 AND ended_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM orders WHERE trip_id = $1 AND status = 'OUT_FOR_DELIVERY')`,
      [rows[0].trip_id],
    );
    await notifyOrder(db, rows[0].id, 'order_delivered');
    await notifyLive(db, {
      type: 'order', storeId: Number(rows[0].store_id), userId: Number(rows[0].user_id),
      orderId: Number(rows[0].id), status: 'DELIVERED',
    });
    return rows[0];
  });
  if (!row) {
    const { rows } = await pool.query('SELECT status FROM orders WHERE id = $1 AND rider_id = $2', [orderId, me.id]);
    if (!rows[0]) throw new HttpError(404, 'order_not_found');
    throw new HttpError(409, 'not_out_for_delivery', { status: rows[0].status });
  }
  res.json({ id: String(row.id), status: 'DELIVERED' });
});

// ===========================================================================
// Admin: managing riders (mounted under /api/admin)
// ===========================================================================

export const adminRidersRouter = Router();

// GET /api/admin/riders -> every rider with their store and deliveries today
adminRidersRouter.get('/riders', async (_req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id, u.name, u.email, u.store_id, s.name AS store_name,
            count(o.id) FILTER (WHERE o.status = 'OUT_FOR_DELIVERY')::int AS on_the_way,
            count(o.id) FILTER (WHERE o.status = 'DELIVERED' AND o.delivered_at >= date_trunc('day', now()))::int AS delivered_today
       FROM users u
       JOIN stores s ON s.id = u.store_id
       LEFT JOIN orders o ON o.rider_id = u.id
      WHERE u.role = 'rider'
      GROUP BY u.id, s.name
      ORDER BY s.name, u.name`,
  );
  res.json(rows);
});

// POST /api/admin/riders { email, storeId } -> makes an existing customer a rider
// 200 | 404 user_not_found / store_not_found | 409 cannot_change_admin
const NewRider = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  storeId: z.number().int().positive(),
});
adminRidersRouter.post('/riders', async (req, res) => {
  const body = NewRider.parse(req.body);
  const { rowCount: storeOk } = await pool.query('SELECT 1 FROM stores WHERE id = $1', [body.storeId]);
  if (!storeOk) throw new HttpError(404, 'store_not_found');
  const { rows } = await pool.query(
    `UPDATE users SET role = 'rider', store_id = $2 WHERE email = $1 AND role <> 'admin'
     RETURNING id, name, email, store_id`,
    [body.email, body.storeId],
  );
  if (!rows[0]) {
    const { rowCount } = await pool.query('SELECT 1 FROM users WHERE email = $1', [body.email]);
    throw rowCount ? new HttpError(409, 'cannot_change_admin') : new HttpError(404, 'user_not_found');
  }
  res.json(rows[0]); // takes effect on the rider's next request (role is checked every time)
});

// DELETE /api/admin/riders/:id -> back to customer | 409 rider_has_deliveries
adminRidersRouter.delete('/riders/:id', async (req, res) => {
  const id = Id.parse(req.params.id);
  const { rows } = await pool.query(
    `UPDATE users SET role = 'customer', store_id = NULL
      WHERE id = $1 AND role = 'rider'
        AND NOT EXISTS (SELECT 1 FROM orders WHERE rider_id = $1 AND status = 'OUT_FOR_DELIVERY')
      RETURNING id`,
    [id],
  );
  if (!rows[0]) {
    const { rows: u } = await pool.query(`SELECT role FROM users WHERE id = $1`, [id]);
    if (!u[0] || u[0].role !== 'rider') throw new HttpError(404, 'rider_not_found');
    throw new HttpError(409, 'rider_has_deliveries');
  }
  res.status(204).end();
});
