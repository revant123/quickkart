import type { RequestHandler } from 'express';
import { config } from '../config/env.js';
import { HttpError } from '../utils/httpError.js';
import { SESSION_COOKIE, verifySessionToken } from '../utils/session.js';
import * as userRepository from '../repositories/user.repository.js';

/**
 * AUTHENTICATION: "who are you?"
 * 401 unless the request carries a valid session cookie. Sets req.user.
 *
 * The signature check proves the token was issued by us. Then ONE primary-key
 * lookup loads the user's CURRENT role and token version:
 *  - a role change (customer -> admin) applies on the next request, no re-login
 *  - bumping token_version (password reset, "log out everywhere") kills old tokens
 * That fixes the usual weakness of JWTs: they can't otherwise be revoked early.
 */
export const authenticate: RequestHandler = async (req, _res, next) => {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) throw new HttpError(401, 'unauthenticated');

  const payload = verifySessionToken(token);
  if (!payload) throw new HttpError(401, 'invalid_session');

  const user = await userRepository.findSessionUser(payload.sub);
  if (!user || (payload.ver ?? 0) !== user.token_version) throw new HttpError(401, 'invalid_session');
  // Demo mode was switched off: the demo accounts stop working at once, open sessions included
  if (user.is_demo && !config.DEMO_LOGIN) throw new HttpError(401, 'invalid_session');

  req.user = {
    id: Number(user.id),
    role: user.role,
    storeId: user.store_id === null ? null : Number(user.store_id),
    emailVerified: user.email_verified_at !== null,
  };
  next();
};
