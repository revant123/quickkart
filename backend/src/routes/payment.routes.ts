import express, { Router } from 'express';
import * as paymentController from '../controllers/payment.controller.js';
import { authenticate } from '../middleware/authenticate.js';
import { validate } from '../middleware/validate.js';
import { FakePayBody } from '../validators/order.validator.js';

// Mounted at /api/payments
export const paymentRoutes = Router();

paymentRoutes.get('/config', paymentController.config);
paymentRoutes.post('/fake/pay', authenticate, validate({ body: FakePayBody }), paymentController.fakePay);

/**
 * Mounted at /api/payments/razorpay/webhook BEFORE express.json() in app.ts: the
 * signature is over the exact raw bytes, and parsing then re-serialising the JSON
 * would change them.
 */
export const razorpayWebhookRoutes = Router();
razorpayWebhookRoutes.post('/', express.raw({ type: '*/*', limit: '1mb' }), paymentController.razorpayWebhook);
