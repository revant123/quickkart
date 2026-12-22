import type { Request, Response } from 'express';
import * as catalogService from '../services/catalog.service.js';
import * as locationService from '../services/location.service.js';
import { openStream, stockView } from '../realtime/liveUpdates.js';
import { paramsOf, queryOf } from '../middleware/validate.js';
import { StoreIdParams } from '../validators/common.validator.js';
import { ProductQuery } from '../validators/catalog.validator.js';
import { NearestQuery, PincodeParams } from '../validators/location.validator.js';
import { pool } from '../database/pool.js';

/** GET /api/stores -> active stores */
export async function listStores(_req: Request, res: Response) {
  res.json(await catalogService.listStores());
}

/** GET /api/categories */
export async function listCategories(_req: Request, res: Response) {
  res.json(await catalogService.listCategories());
}

/** GET /api/stores/:storeId/slots -> upcoming delivery slots that still have room */
export async function listSlots(req: Request, res: Response) {
  res.json(await catalogService.listSlots(paramsOf(req, StoreIdParams).storeId));
}

/** GET /api/stores/:storeId/products?q=&category=&limit=&cursor= */
export async function listProducts(req: Request, res: Response) {
  const { storeId } = paramsOf(req, StoreIdParams);
  const { page, cacheStatus } = await catalogService.listProducts(storeId, queryOf(req, ProductQuery));
  res.set('X-Cache', cacheStatus); // HIT / MISS / OFF: visible in the browser's network tab
  res.json(page);
}

/**
 * GET /api/stores/:storeId/live -> Server-Sent Events for one store:
 *   event: stock  data: [{ productId, in_stock, low_stock, price_paise?, listed? }]
 *   event: slot   data: { slotId, free }
 * Customers see stock as in/out plus a count only when it's low, never exact numbers.
 */
export async function storeLive(req: Request, res: Response) {
  const { storeId } = paramsOf(req, StoreIdParams);
  await catalogService.assertStoreActive(storeId);
  openStream(req, res, (e) => {
    if (e.storeId !== storeId) return null;
    if (e.type === 'stock') {
      return {
        event: 'stock',
        data: e.items.map((i) => ({
          productId: i.productId,
          ...stockView(i.stock),
          ...(i.pricePaise !== undefined && { price_paise: i.pricePaise }),
          ...(i.listed !== undefined && { listed: i.listed }),
        })),
      };
    }
    if (e.type === 'slot') return { event: 'slot', data: { slotId: e.slotId, free: e.free } };
    return null; // order events are private
  });
}

/** GET /api/stores/nearest?lat=&lng=  or  ?pincode= -> { point, stores } */
export async function nearestStores(req: Request, res: Response) {
  res.json(await locationService.nearestStores(queryOf(req, NearestQuery)));
}

/** GET /api/pincodes/:pincode -> area and city (to fill in the address form) */
export async function pincode(req: Request, res: Response) {
  res.json(await locationService.pincodePoint(pool, paramsOf(req, PincodeParams).pincode));
}
