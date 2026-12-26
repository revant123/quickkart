import { Router } from 'express';
import * as authController from '../controllers/auth.controller.js';
import { authenticate } from '../middleware/authenticate.js';
import { validate } from '../middleware/validate.js';
import { DemoLoginBody, EmailBody, LoginBody, RegisterBody, ResetPasswordBody, TokenBody } from '../validators/auth.validator.js';

// ROUTES = the API map. Each line: method + path -> middleware chain -> controller.
//   authenticate : must be logged in (401)
//   authorize    : must have the role (403)
//   validate     : the request must match the schema (400)

// Mounted at /api/auth
export const authRoutes = Router();

authRoutes.post('/register', validate({ body: RegisterBody }), authController.register);
authRoutes.post('/login', validate({ body: LoginBody }), authController.login);
// Demo mode (DEMO_LOGIN=true): one-tap login as a sample customer, store admin or rider
authRoutes.get('/demo', authController.demoInfo);
authRoutes.post('/demo-login', validate({ body: DemoLoginBody }), authController.demoLogin);
authRoutes.post('/logout', authenticate, authController.logout);
authRoutes.post('/logout-all', authenticate, authController.logoutAll);
authRoutes.get('/me', authenticate, authController.me);

// Email verification (no login needed: the link may be opened on another device)
authRoutes.post('/verify-email', validate({ body: TokenBody }), authController.verifyEmail);
authRoutes.post('/resend-verification', authenticate, authController.resendVerification);

// Password reset
authRoutes.post('/forgot-password', validate({ body: EmailBody }), authController.forgotPassword);
authRoutes.post('/reset-password', validate({ body: ResetPasswordBody }), authController.resetPassword);
