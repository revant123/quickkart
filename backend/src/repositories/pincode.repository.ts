import type { Queryable } from '../database/pool.js';

export type PincodePoint = {
  pincode: string; area: string; city: string; state: string | null; lat: number; lng: number;
  /** false: India Post's estimate, right town but possibly 10-40 km off */
  precise: boolean;
};

export async function findByPincode(db: Queryable, pincode: string): Promise<PincodePoint | undefined> {
  const { rows } = await db.query(
    'SELECT pincode, area, city, state, lat, lng, precise FROM pincodes WHERE pincode = $1',
    [pincode],
  );
  return rows[0];
}
