import { withTransaction, type Queryable } from '../database/pool.js';
import { HttpError } from '../utils/httpError.js';
import { notifyLive } from '../realtime/liveUpdates.js';
import * as orderRepository from '../repositories/order.repository.js';
import * as paymentRepository from '../repositories/payment.repository.js';
import { fakeCheckoutSuccess, getGateway, hmacHex, signaturesMatch } from '../integrations/paymentGateway.js';
import { notifyOrder } from './notification.service.js';
import { cancelOrder } from './order.service.js';

// ---------------------------------------------------------------------------
// Online payment, step by step:
//   1. POST /api/orders  {paymentMethod:'online'}  -> order PENDING_PAYMENT; stock
//      and slot are held (same safe checkout as cash orders).
//   2. POST /api/orders/:id/payment                 -> creates the gateway order.
//      Deliberately OUTSIDE the checkout transaction: a slow network call there
//      would keep the stock row locked and stall every other buyer.
//   3. The browser opens Razorpay; the customer pays.
//   4. POST /api/orders/:id/payment/verify          -> we check the signature and
//      mark the order PLACED. The webhook (Razorpay -> us) does the same thing, in
//      case the customer closed the tab before step 4.
//   5. Nobody paid within PAYMENT_EXPIRY_MINUTES?   -> job cancels, stock returns.
//   6. Money arrived for a cancelled order?         -> refund job pays it back.
// ---------------------------------------------------------------------------

/** Which gateway the browser should open. */
export function gatewayConfig() {
  const g = getGateway();
  return { provider: g.provider, keyId: g.keyId };
}

async function ownOrder(orderId: number, userId: number) {
  const order = await orderRepository.findForPayment(orderId, userId);
  if (!order) throw new HttpError(404, 'order_not_found');
  return order;
}

/** Step 2: the details the browser needs to open the payment window. Safe to call repeatedly. */
export async function startPayment(orderId: number, userId: number) {
  const order = await ownOrder(orderId, userId);
  if (order.status !== 'PENDING_PAYMENT') {
    throw new HttpError(409, 'not_awaiting_payment', { status: order.status, paymentStatus: order.payment_status });
  }
  if (order.payment_expires_at && order.payment_expires_at.getTime() < Date.now()) {
    throw new HttpError(409, 'payment_expired');
  }
  const gateway = getGateway();

  let payment = await paymentRepository.findByOrder(orderId);
  // First attempt, or Razorpay keys were added since the last attempt: create a gateway order
  if (!payment || (payment.provider !== gateway.provider && payment.status === 'created')) {
    const gwOrder = await gateway.createOrder(order.total_paise, `qk-order-${order.id}`, {
      quickkart_order_id: String(order.id),
    });
    if (payment) await paymentRepository.switchProvider(order.id, gateway.provider, gwOrder.id);
    // Two clicks at once both create a gateway order; the first insert wins
    // (the other is never paid, so it costs nothing).
    else await paymentRepository.insert(order.id, gateway.provider, gwOrder.id, order.total_paise);
    payment = (await paymentRepository.findByOrder(orderId))!;
  }
  return {
    provider: payment.provider,
    keyId: gateway.keyId,
    providerOrderId: payment.provider_order_id,
    amountPaise: payment.amount_paise,
    currency: 'INR',
    expiresAt: order.payment_expires_at?.toISOString() ?? null,
    prefill: { name: order.name, email: order.email, contact: order.phone ?? '' },
  };
}

/**
 * Records a successful payment and moves the order PENDING_PAYMENT -> PLACED.
 * Idempotent: the browser AND the webhook both report the same payment, often
 * within milliseconds; the payment row lock makes the second one a no-op.
 */
export async function recordPayment(db: Queryable, providerOrderId: string, providerPaymentId: string) {
  const payment = await paymentRepository.lockByProviderOrder(db, providerOrderId);
  if (!payment) return null; // not one of ours
  if (payment.status !== 'created') return { orderId: String(payment.order_id), duplicate: true };

  await paymentRepository.markPaid(db, payment.id, providerPaymentId);
  const placed = await orderRepository.markPaid(db, payment.order_id);
  if (placed) {
    await notifyOrder(db, placed.id, 'order_placed');
    await notifyLive(db, {
      type: 'order', storeId: Number(placed.store_id), userId: Number(placed.user_id), orderId: Number(placed.id), status: 'PLACED',
    });
    return { orderId: String(placed.id), duplicate: false };
  }
  // The order was cancelled (payment window expired, or the customer cancelled)
  // before the money arrived. We have money for nothing: refund it.
  await orderRepository.markRefundPendingIfCancelled(db, payment.order_id);
  return { orderId: String(payment.order_id), duplicate: false, refunding: true };
}

/** Step 4: the browser reports success. Never trust it: check the signature first. */
export async function verifyPayment(
  orderId: number,
  userId: number,
  body: { razorpay_payment_id: string; razorpay_signature: string },
) {
  await ownOrder(orderId, userId);
  const payment = await paymentRepository.findByOrder(orderId);
  if (!payment) throw new HttpError(409, 'payment_not_started');
  // Sign OUR stored gateway order id, not the one the browser sent (per Razorpay's docs)
  const expected = getGateway().checkoutSignature(payment.provider_order_id, body.razorpay_payment_id);
  if (!signaturesMatch(expected, body.razorpay_signature)) throw new HttpError(400, 'invalid_payment_signature');

  await withTransaction((db) => recordPayment(db, payment.provider_order_id, body.razorpay_payment_id));
  const o = await orderRepository.findSummary(orderId);
  return { orderId: String(o.id), status: o.status, paymentStatus: o.payment_status };
}

/** The built-in test gateway's "payment window": what Razorpay would return. */
export async function fakePay(userId: number, providerOrderId: string, outcome: 'success' | 'failure') {
  if (getGateway().provider !== 'fake') throw new HttpError(404, 'not_found');
  if (!(await paymentRepository.belongsToUser(providerOrderId, userId))) throw new HttpError(404, 'payment_not_found');
  if (outcome === 'failure') throw new HttpError(402, 'payment_declined');
  return fakeCheckoutSuccess(providerOrderId);
}

/**
 * Razorpay's servers tell us about a payment. The signature is over the exact raw
 * bytes. Same event delivered twice? Recorded in the SAME transaction as its
 * effect, so the second delivery does nothing, and a failed one can be retried.
 */
export async function handleWebhook(raw: unknown, signature: string | undefined, eventIdHeader: string | undefined) {
  const secret = getGateway().webhookSecret;
  if (!secret) throw new HttpError(404, 'webhooks_not_configured');
  if (!Buffer.isBuffer(raw) || !signaturesMatch(hmacHex(secret, raw), signature)) {
    throw new HttpError(400, 'invalid_webhook_signature');
  }
  const event = JSON.parse(raw.toString('utf8'));
  const eventId = eventIdHeader ?? `${event.event}:${event.payload?.payment?.entity?.id}`;
  const entity = event.payload?.payment?.entity;

  return withTransaction(async (db) => {
    if (!(await paymentRepository.recordEvent(db, eventId, event.event))) return 'duplicate';
    if ((event.event === 'payment.captured' || event.event === 'order.paid') && entity?.order_id) {
      const r = await recordPayment(db, entity.order_id, entity.id);
      return r ? 'recorded' : 'unknown_order';
    }
    if (event.event === 'payment.failed' && entity?.order_id) {
      await paymentRepository.noteFailure(db, entity.order_id, String(entity.error_description ?? 'payment failed'));
      return 'failure_noted';
    }
    return 'ignored';
  });
}

// ---- Used by the background jobs (jobs/payment.jobs.ts) ------------------------

/** Cancels online orders whose payment didn't arrive in time. Returns how many. */
export async function expireUnpaid(): Promise<number> {
  let n = 0;
  for (const id of await orderRepository.listExpiredUnpaidIds()) {
    try {
      await cancelOrder(id, { reason: 'payment_expired' });
      n++;
    } catch (e) {
      // 409: the payment landed a moment ago and the order is PLACED now. Fine.
      if (!(e instanceof HttpError && e.status === 409)) throw e;
    }
  }
  return n;
}

/**
 * Pays back cancelled orders that had been paid online. The job runs on one
 * instance at a time (advisory lock), so the same refund is never requested twice
 * concurrently; the gateway also refuses to refund more than was paid.
 */
export async function refundDue(): Promise<number> {
  const gateway = getGateway();
  let n = 0;
  for (const r of await paymentRepository.listRefundsDue()) {
    if (r.provider !== gateway.provider) continue; // keys changed since; leave it for a human
    try {
      const refund = await gateway.refund(r.provider_payment_id, r.amount_paise);
      await withTransaction(async (db) => {
        await paymentRepository.markRefunded(db, r.payment_id, refund.id);
        await orderRepository.markRefunded(db, r.order_id);
        await notifyOrder(db, r.order_id, 'payment_refunded', { refundPaise: r.amount_paise });
      });
      n++;
    } catch (e) {
      await paymentRepository.noteRefundError(r.payment_id, String((e as Error).message));
    }
  }
  return n;
}
