import type { RequestHandler } from 'express';
import { HttpError } from '../utils/httpError.js';
import type { Role } from '../types/auth.js';

/**
 * AUTHORIZATION: "are you allowed to do this?"
 * 403 unless the logged-in user has one of the given roles.
 * Always used AFTER authenticate, so a logged-out visitor gets 401, not 403.
 *
 *   router.use(authenticate, authorize('admin'))
 */
export const authorize =
  (...roles: Role[]): RequestHandler =>
  (req, _res, next) => {
    if (!req.user || !roles.includes(req.user.role)) throw new HttpError(403, 'forbidden');
    next();
  };
