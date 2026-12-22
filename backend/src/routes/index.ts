import { Router, type RequestHandler } from 'express';
import { addressRoutes } from './address.routes.js';
import { adminRoutes } from './admin.routes.js';
import { authRoutes } from './auth.routes.js';
import { cartRoutes } from './cart.routes.js';
import { catalogRoutes } from './catalog.routes.js';
import { orderRoutes } from './order.routes.js';
import { paymentRoutes } from './payment.routes.js';
import { riderRoutes } from './rider.routes.js';

/**
 * Every /api route, in one place:
 *
 *   /api/auth          register, login, logout, email verification, password reset
 *   /api/...           public shop: stores, categories, products, slots, pincodes, photos
 *   /api/me/addresses  my saved addresses                 (customer)
 *   /api/cart          my persistent cart                 (customer)
 *   /api/orders        checkout, history, cancel, pay     (customer)
 *   /api/payments      gateway config, test gateway
 *   /api/rider         pick up and deliver                (rider)
 *   /api/admin         stores, stock, orders, riders, reports (admin)
 */
export function apiRoutes(limits: { checkout: RequestHandler }) {
  const api = Router();
  api.use('/auth', authRoutes);
  api.use('/me/addresses', addressRoutes);
  api.use('/cart', cartRoutes);
  api.use('/orders', orderRoutes(limits.checkout));
  api.use('/payments', paymentRoutes);
  api.use('/rider', riderRoutes);
  api.use('/admin', adminRoutes);
  api.use('/', catalogRoutes);
  return api;
}
