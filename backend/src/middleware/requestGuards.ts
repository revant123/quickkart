import type { RequestHandler } from 'express';
import { HttpError } from '../utils/httpError.js';

/**
 * Checkout must carry an Idempotency-Key header: a fresh UUID per intended order,
 * reused when the client retries. Checked BEFORE the body is validated.
 */
export const requireIdempotencyKey: RequestHandler = (req, _res, next) => {
  const key = req.get('Idempotency-Key');
  if (!key || key.length > 255) throw new HttpError(400, 'idempotency_key_required');
  next();
};

/** Private, fast-changing data (the cart): browsers and proxies must never cache it. */
export const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};
