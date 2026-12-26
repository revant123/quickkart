import { pool, withTransaction } from '../database/pool.js';
import { HttpError } from '../utils/httpError.js';
import * as slotRepository from '../repositories/slot.repository.js';
import * as storeRepository from '../repositories/store.repository.js';
import { pincodePoint } from './location.service.js';
import type { NewStoreInput } from '../validators/admin.validator.js';

// ---------------------------------------------------------------------------
// Admin: opening and managing dark stores anywhere in India.
//
// A new store gets, in ONE transaction: its row (location from the pincode, or exact
// coordinates if given), its own selection of the catalogue (stock_store(), ~60% of
// products with their own prices) and delivery slots for the next 2 days. Either the
// store is ready to sell, or it doesn't exist.
// ---------------------------------------------------------------------------

/** Every store, or only `storeId` (a store admin's own). */
export const listAll = (storeId: number | null) => storeRepository.listWithProductCounts(storeId);

/** 404 pincode_unknown | 409 store_name_taken */
export function create(input: NewStoreInput) {
  return withTransaction(async (db) => {
    const place = await pincodePoint(db, input.pincode);
    const exact = input.lat !== undefined && input.lng !== undefined;
    if (await storeRepository.nameTaken(db, input.name)) throw new HttpError(409, 'store_name_taken');
    const store = await storeRepository.insert(db, {
      name: input.name,
      city: place.city,
      pincode: input.pincode,
      address: input.address || `${place.area}, ${place.city}`,
      lat: exact ? input.lat! : place.lat,
      lng: exact ? input.lng! : place.lng,
      radiusKm: input.radiusKm,
    });
    const products = await storeRepository.stockStore(db, store.id);
    const slots = await slotRepository.openForNextTwoDays(db, Number(store.id));
    return { ...store, products, slots };
  });
}

/** 404 store_not_found. Reopening a store makes sure it's bookable. */
export async function update(id: number, patch: { name?: string; address?: string; radiusKm?: number; isActive?: boolean }) {
  const store = await storeRepository.update(id, patch);
  if (!store) throw new HttpError(404, 'store_not_found');
  if (patch.isActive) await slotRepository.openForNextTwoDays(pool, id);
  return store;
}
