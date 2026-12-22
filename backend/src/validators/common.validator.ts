import { z } from 'zod';

// Building blocks shared by several features.

/** A positive integer id from the URL ("42" -> 42). */
export const Id = z.coerce.number().int().positive();
export const IdParams = z.object({ id: Id });
export const StoreIdParams = z.object({ storeId: Id });

export const Pincode = z.string().regex(/^[1-9][0-9]{5}$/, 'a 6-digit pincode');

export const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const Password = z.string().min(8).max(128);

/** Admin PATCH bodies must change at least one field. */
export const nonEmpty = <T extends z.ZodObject>(schema: T) =>
  schema.refine((b) => Object.keys(b).length > 0, { message: 'nothing to update' });
