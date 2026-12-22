import type { Request, Response } from 'express';
import * as paymentService from '../services/payment.service.js';
import { bodyOf } from '../middleware/validate.js';
import { FakePayBody } from '../validators/order.validator.js';

/** GET /api/payments/config -> which gateway the browser should open */
export function config(_req: Request, res: Response) {
  res.json(paymentService.gatewayConfig());
}

/** POST /api/payments/fake/pay { providerOrderId, outcome } (built-in test gateway only) */
export async function fakePay(req: Request, res: Response) {
  const { providerOrderId, outcome } = bodyOf(req, FakePayBody);
  res.json(await paymentService.fakePay(req.user!.id, providerOrderId, outcome));
}

/** POST /api/payments/razorpay/webhook (Razorpay's servers -> us; body is the RAW bytes) */
export async function razorpayWebhook(req: Request, res: Response) {
  const result = await paymentService.handleWebhook(
    req.body,
    req.get('X-Razorpay-Signature'),
    req.get('x-razorpay-event-id'),
  );
  // 2xx for every event we understood, so Razorpay stops retrying
  res.json({ ok: true, result });
}
