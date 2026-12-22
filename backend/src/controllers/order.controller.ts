import type { Request, Response } from 'express';
import { config } from '../config/env.js';
import { HttpError } from '../utils/httpError.js';
import { openStream } from '../realtime/liveUpdates.js';
import * as checkoutService from '../services/checkout.service.js';
import * as orderService from '../services/order.service.js';
import * as paymentService from '../services/payment.service.js';
import { bodyOf, paramsOf } from '../middleware/validate.js';
import { IdParams } from '../validators/common.validator.js';
import { CheckoutBody, VerifyPaymentBody } from '../validators/order.validator.js';

/**
 * POST /api/orders   (header Idempotency-Key: a fresh UUID per order, reused on retries)
 * 201 created (or replayed) | 403 email_not_verified | 409 out_of_stock / slot_unavailable
 * 422 key reused with a different body
 */
export async function placeOrder(req: Request, res: Response) {
  const input = bodyOf(req, CheckoutBody);
  if (config.REQUIRE_VERIFIED_EMAIL && !req.user!.emailVerified) throw new HttpError(403, 'email_not_verified');
  const result = await checkoutService.placeOrder(req.user!.id, req.get('Idempotency-Key')!, input);
  if (result.replay) res.set('Idempotent-Replayed', 'true');
  res.status(result.status).json(result.body);
}

/** GET /api/orders -> my order history, newest first, each with its items */
export async function listMine(req: Request, res: Response) {
  res.json(await orderService.listForUser(req.user!.id));
}

/** GET /api/orders/:id -> one of MY orders (404 if it isn't mine) */
export async function getMine(req: Request, res: Response) {
  res.json(await orderService.getOrder(paramsOf(req, IdParams).id, req.user!.id));
}

/** POST /api/orders/:id/cancel -> 200 | 404 | 409 cannot_cancel */
export async function cancelMine(req: Request, res: Response) {
  res.json(await orderService.cancelOrder(paramsOf(req, IdParams).id, { userId: req.user!.id, reason: 'customer' }));
}

/** GET /api/orders/live -> Server-Sent Events: status changes of MY orders only */
export function myOrdersLive(req: Request, res: Response) {
  const me = req.user!.id;
  openStream(req, res, (e) =>
    e.type === 'order' && e.userId === me ? { event: 'order', data: { orderId: e.orderId, status: e.status } } : null,
  );
}

/** POST /api/orders/:id/payment -> details for opening the payment window */
export async function startPayment(req: Request, res: Response) {
  res.json(await paymentService.startPayment(paramsOf(req, IdParams).id, req.user!.id));
}

/** POST /api/orders/:id/payment/verify { razorpay_payment_id, razorpay_signature } */
export async function verifyPayment(req: Request, res: Response) {
  res.json(await paymentService.verifyPayment(paramsOf(req, IdParams).id, req.user!.id, bodyOf(req, VerifyPaymentBody)));
}
