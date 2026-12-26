import type { Request, Response } from 'express';
import * as authService from '../services/auth.service.js';
import * as demoService from '../services/demo.service.js';
import { config } from '../config/env.js';
import { clearSession, setSession } from '../utils/session.js';
import { bodyOf } from '../middleware/validate.js';
import { DemoLoginBody, EmailBody, LoginBody, RegisterBody, ResetPasswordBody, TokenBody } from '../validators/auth.validator.js';

// ---------------------------------------------------------------------------
// CONTROLLER = the HTTP layer. Reads the (already validated) request, calls ONE
// service function, and writes the response: status code, cookies, JSON.
// No SQL and no business rules here.
// ---------------------------------------------------------------------------

/** POST /api/auth/register -> 201 + user (and logged in) | 409 email_taken */
export async function register(req: Request, res: Response) {
  const { user, tokenVersion } = await authService.register(bodyOf(req, RegisterBody));
  setSession(res, { id: user.id, token_version: tokenVersion });
  res.status(201).json(user);
}

/** POST /api/auth/login -> 200 + user | 401 invalid_credentials */
export async function login(req: Request, res: Response) {
  const { email, password } = bodyOf(req, LoginBody);
  const { user, tokenVersion } = await authService.login(email, password);
  setSession(res, { id: user.id, token_version: tokenVersion });
  res.json(user);
}

/** GET /api/auth/demo -> { enabled }: should the login page show the instant login buttons? */
export function demoInfo(_req: Request, res: Response) {
  res.json({ enabled: config.DEMO_LOGIN });
}

/** POST /api/auth/demo-login { role, storeId?, userId? } -> 200 + user | 404 when demo mode is off */
export async function demoLogin(req: Request, res: Response) {
  const { user, tokenVersion } = await demoService.demoLogin(bodyOf(req, DemoLoginBody));
  setSession(res, { id: user.id, token_version: tokenVersion });
  res.json(user);
}

/** POST /api/auth/logout -> 204 (this browser only) */
export function logout(_req: Request, res: Response) {
  clearSession(res);
  res.status(204).end();
}

/** POST /api/auth/logout-all -> 204: every session on every device stops working */
export async function logoutAll(req: Request, res: Response) {
  await authService.logoutEverywhere(req.user!.id);
  clearSession(res);
  res.status(204).end();
}

/** GET /api/auth/me -> the logged-in user */
export async function me(req: Request, res: Response) {
  res.json(await authService.me(req.user!.id));
}

/** POST /api/auth/verify-email { token } -> 200 + user | 400 invalid_or_expired_token */
export async function verifyEmail(req: Request, res: Response) {
  res.json(await authService.verifyEmail(bodyOf(req, TokenBody).token));
}

/** POST /api/auth/resend-verification -> 202 | 409 already_verified */
export async function resendVerification(req: Request, res: Response) {
  await authService.resendVerification(req.user!.id);
  res.status(202).json({ ok: true });
}

/** POST /api/auth/forgot-password { email } -> ALWAYS 202 (doesn't reveal who has an account) */
export async function forgotPassword(req: Request, res: Response) {
  await authService.forgotPassword(bodyOf(req, EmailBody).email);
  res.status(202).json({ ok: true });
}

/** POST /api/auth/reset-password { token, password } -> 204 | 400 invalid_or_expired_token */
export async function resetPassword(req: Request, res: Response) {
  const { token, password } = bodyOf(req, ResetPasswordBody);
  await authService.resetPassword(token, password);
  clearSession(res);
  res.status(204).end();
}
