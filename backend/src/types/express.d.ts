import type { SessionUser } from './auth.js';

// Tells TypeScript that req.user exists after the authenticate middleware runs.
declare global {
  namespace Express {
    interface Request {
      user?: SessionUser;
    }
  }
}

export {};
