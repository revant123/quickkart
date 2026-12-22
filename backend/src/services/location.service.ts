import { pool, type Queryable } from '../database/pool.js';
import { HttpError } from '../utils/httpError.js';
import * as pincodeRepository from '../repositories/pincode.repository.js';
import * as storeRepository from '../repositories/store.repository.js';

// ---------------------------------------------------------------------------
// Which store delivers to a point? Distances use km_between() (haversine, in
// migration 0004). With a handful of stores a full scan is instant; with
// thousands you'd add PostGIS and a spatial index (docs/scaling.md).
// ---------------------------------------------------------------------------

export type Point = { lat: number; lng: number };

/** The centre point of a pincode we know, or 404 pincode_unknown. */
export async function pincodePoint(db: Queryable, pincode: string) {
  const place = await pincodeRepository.findByPincode(db, pincode);
  if (!place) throw new HttpError(404, 'pincode_unknown');
  return place;
}

/** Nearest stores to a GPS point or a typed pincode, each marked with whether it delivers there. */
export async function nearestStores(q: { lat: number; lng: number } | { pincode: string }) {
  const point =
    'pincode' in q
      ? await pincodePoint(pool, q.pincode)
      : { lat: q.lat, lng: q.lng, pincode: null, area: null, city: null };
  return { point, stores: await storeRepository.listByDistance(pool, point) };
}

/** Throws 409 outside_delivery_area unless `storeId` delivers to point `p`. */
export async function assertDelivers(db: Queryable, storeId: number, p: Point) {
  const check = await storeRepository.deliveryCheck(db, storeId, p);
  if (!check) throw new HttpError(404, 'store_not_found');
  if (!check.ok) {
    throw new HttpError(409, 'outside_delivery_area', { distanceKm: check.distance_km, radiusKm: check.radius_km });
  }
}
