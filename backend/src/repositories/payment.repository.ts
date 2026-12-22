import { pool, type Queryable } from '../database/pool.js';

// payments (one per online order) and payment_events (webhooks already handled).

export type PaymentRow = { provider: 'razorpay' | 'fake'; provider_order_id: string; amount_paise: number; status: string };

export async function findByOrder(orderId: number | string) {
  const { rows } = await pool.query(
    'SELECT provider, provider_order_id, amount_paise, status FROM payments WHERE order_id = $1',
    [orderId],
  );
  return rows[0] as PaymentRow | undefined;
}

/** Two clicks at once both create a gateway order; ON CONFLICT keeps the first. */
export async function insert(orderId: string, provider: string, providerOrderId: string, amountPaise: number) {
  await pool.query(
    `INSERT INTO payments (order_id, provider, provider_order_id, amount_paise)
     VALUES ($1, $2, $3, $4) ON CONFLICT (order_id) DO NOTHING`,
    [orderId, provider, providerOrderId, amountPaise],
  );
}

/** Razorpay keys were added since the last attempt: point the unpaid payment at the new gateway order. */
export async function switchProvider(orderId: string, provider: string, providerOrderId: string) {
  await pool.query(
    `UPDATE payments SET provider = $2, provider_order_id = $3, updated_at = now()
      WHERE order_id = $1 AND status = 'created'`,
    [orderId, provider, providerOrderId],
  );
}

/** Locks the payment row: the browser and the webhook report the same payment at once. */
export async function lockByProviderOrder(db: Queryable, providerOrderId: string) {
  const { rows } = await db.query(
    'SELECT id, order_id, status FROM payments WHERE provider_order_id = $1 FOR UPDATE',
    [providerOrderId],
  );
  return rows[0] as { id: string; order_id: string; status: string } | undefined;
}

export async function markPaid(db: Queryable, paymentId: string, providerPaymentId: string) {
  await db.query(`UPDATE payments SET status = 'paid', provider_payment_id = $2, updated_at = now() WHERE id = $1`, [
    paymentId, providerPaymentId,
  ]);
}

export async function noteFailure(db: Queryable, providerOrderId: string, reason: string) {
  await db.query(
    `UPDATE payments SET last_error = $2, updated_at = now() WHERE provider_order_id = $1 AND status = 'created'`,
    [providerOrderId, reason.slice(0, 500)],
  );
}

/** Is this gateway order one of this customer's? (test gateway's "payment window") */
export async function belongsToUser(providerOrderId: string, userId: number) {
  const { rows } = await pool.query(
    `SELECT 1 FROM payments p JOIN orders o ON o.id = p.order_id
      WHERE p.provider_order_id = $1 AND o.user_id = $2`,
    [providerOrderId, userId],
  );
  return rows.length > 0;
}

/** Records a webhook event. False if it was already handled (Razorpay retries). */
export async function recordEvent(db: Queryable, eventId: string, eventType: string) {
  const fresh = await db.query(
    'INSERT INTO payment_events (event_id, event_type) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [eventId, eventType],
  );
  return fresh.rowCount !== 0;
}

// ---- Refunds ----------------------------------------------------------------

export async function listRefundsDue() {
  const { rows } = await pool.query(
    `SELECT o.id AS order_id, p.id AS payment_id, p.provider, p.provider_payment_id, p.amount_paise
       FROM orders o JOIN payments p ON p.order_id = o.id
      WHERE o.payment_status = 'refund_pending' AND p.status = 'paid'
      ORDER BY o.id LIMIT 20`,
  );
  return rows as { order_id: string; payment_id: string; provider: string; provider_payment_id: string; amount_paise: number }[];
}

export async function markRefunded(db: Queryable, paymentId: string, refundId: string) {
  await db.query(
    `UPDATE payments SET status = 'refunded', refund_id = $2, last_error = NULL, updated_at = now() WHERE id = $1`,
    [paymentId, refundId],
  );
}

export async function noteRefundError(paymentId: string, message: string) {
  await pool.query('UPDATE payments SET last_error = $2, updated_at = now() WHERE id = $1', [
    paymentId, message.slice(0, 500),
  ]);
}
