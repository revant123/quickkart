import type { RequestHandler } from 'express';
import { HttpError } from '../utils/httpError.js';
import type { SessionUser } from '../types/auth.js';

// ---------------------------------------------------------------------------
// Which stores may this admin manage? Used AFTER authorize('admin').
//   users.store_id NULL : head office, every store (ADMIN_EMAILS, make-admin.sh)
//   users.store_id set  : a store admin, only that store
// ---------------------------------------------------------------------------

/** The admin's one store, or null for head office. */
export const adminStore = (user: SessionUser): number | null => user.storeId;

/**
 * The store a request may work on: the one asked for, or by default the admin's own.
 * Undefined = every store (head office, nothing asked for). 403 for someone else's store.
 */
export function storeFor(user: SessionUser, requested?: number): number | undefined {
  const own = adminStore(user);
  if (own === null) return requested;
  if (requested !== undefined && requested !== own) throw new HttpError(403, 'other_store');
  return own;
}

/** Routes with :storeId in the path. */
export const ownStoreOnly: RequestHandler = (req, _res, next) => {
  storeFor(req.user!, Number(req.params.storeId));
  next();
};

/** Things that affect every store: opening or closing stores, shared product photos. */
export const headOfficeOnly: RequestHandler = (req, _res, next) => {
  if (adminStore(req.user!) !== null) throw new HttpError(403, 'head_office_only');
  next();
};
