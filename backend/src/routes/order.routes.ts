import { Router, type RequestHandler } from 'express';
import * as orderController from '../controllers/order.controller.js';
import { authenticate } from '../middleware/authenticate.js';
import { requireIdempotencyKey } from '../middleware/requestGuards.js';
import { validate } from '../middleware/validate.js';
import { IdParams } from '../validators/common.validator.js';
import { CheckoutBody, VerifyPaymentBody } from '../validators/order.validator.js';

// Mounted at /api/orders. Every route needs a logged-in customer.
// `checkoutLimiter` caps orders and payment attempts per user (rate limiting).
export function orderRoutes(checkoutLimiter: RequestHandler) {
  const router = Router();
  router.use(authenticate);

  router.post('/', checkoutLimiter, requireIdempotencyKey, validate({ body: CheckoutBody }), orderController.placeOrder);
  router.get('/', orderController.listMine);
  router.get('/live', orderController.myOrdersLive); // before /:id so "live" isn't read as an id
  router.get('/:id', validate({ params: IdParams }), orderController.getMine);
  router.post('/:id/cancel', validate({ params: IdParams }), orderController.cancelMine);

  // Online payment for an order (see services/payment.service.ts)
  router.post('/:id/payment', checkoutLimiter, validate({ params: IdParams }), orderController.startPayment);
  router.post(
    '/:id/payment/verify',
    validate({ params: IdParams, body: VerifyPaymentBody }),
    orderController.verifyPayment,
  );

  return router;
}
