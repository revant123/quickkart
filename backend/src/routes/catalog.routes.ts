import { Router } from 'express';
import * as catalogController from '../controllers/catalog.controller.js';
import * as imageController from '../controllers/image.controller.js';
import { validate } from '../middleware/validate.js';
import { IdParams, StoreIdParams } from '../validators/common.validator.js';
import { ProductQuery } from '../validators/catalog.validator.js';
import { NearestQuery, PincodeParams } from '../validators/location.validator.js';

// Public shop pages: no login needed. Mounted at /api
export const catalogRoutes = Router();

// Registered before /stores/:storeId/... so "nearest" isn't read as a store id
catalogRoutes.get('/stores/nearest', validate({ query: NearestQuery }), catalogController.nearestStores);
catalogRoutes.get('/pincodes/:pincode', validate({ params: PincodeParams }), catalogController.pincode);

catalogRoutes.get('/stores', catalogController.listStores);
catalogRoutes.get('/categories', catalogController.listCategories);
catalogRoutes.get('/stores/:storeId/slots', validate({ params: StoreIdParams }), catalogController.listSlots);
catalogRoutes.get('/stores/:storeId/live', validate({ params: StoreIdParams }), catalogController.storeLive);
catalogRoutes.get(
  '/stores/:storeId/products',
  validate({ params: StoreIdParams, query: ProductQuery }),
  catalogController.listProducts,
);

catalogRoutes.get('/products/:id/image', validate({ params: IdParams }), imageController.get);
