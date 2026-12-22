import type { Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config/env.js';

// ---------------------------------------------------------------------------
// The login session: a signed JWT in an httpOnly cookie. Any API container can
// check it (no server-side session store), which keeps the API stateless.
// ---------------------------------------------------------------------------

export const SESSION_COOKIE = 'session';
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export type SessionToken = { sub: string; ver?: number };

/** Signs a JWT holding the user id and token version, and sets it as an httpOnly cookie. */
export function setSession(res: Response, user: { id: string | number; token_version: number }) {
  const token = jwt.sign({ sub: String(user.id), ver: user.token_version }, config.JWT_SECRET, {
    expiresIn: '7d',
  });
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true, // XSS can't steal it
    sameSite: 'lax', // other sites' forms can't send it with cross-site POSTs (CSRF defence)
    secure: config.COOKIE_SECURE, // HTTPS only, once deployed with HTTPS
    maxAge: SEVEN_DAYS_MS,
  });
}

export function clearSession(res: Response) {
  res.clearCookie(SESSION_COOKIE);
}

/** The token's payload if the signature is ours and it hasn't expired, else null. */
export function verifySessionToken(token: string): SessionToken | null {
  try {
    return jwt.verify(token, config.JWT_SECRET) as SessionToken;
  } catch {
    return null;
  }
}
