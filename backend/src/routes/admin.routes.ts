import { Router } from 'express';
import multer from 'multer';
import * as inventoryController from '../controllers/admin/inventory.controller.js';
import * as orderController from '../controllers/admin/order.controller.js';
import * as reportController from '../controllers/admin/report.controller.js';
import * as riderController from '../controllers/admin/rider.controller.js';
import * as storeController from '../controllers/admin/store.controller.js';
import * as imageController from '../controllers/image.controller.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';
import { headOfficeOnly, ownStoreOnly } from '../middleware/storeScope.js';
import { validate } from '../middleware/validate.js';
import { MAX_IMAGE_BYTES } from '../utils/imageType.js';
import { IdParams, StoreIdParams } from '../validators/common.validator.js';
import {
  AdminOrdersQuery, InventoryParams, InventoryPatchBody, InventoryQuery, NewRiderBody, NewSlotBody, NewStoreBody,
  OrderStatusBody, SalesQuery, SlotsReportQuery, StorePatchBody, TopProductsQuery,
} from '../validators/admin.validator.js';

// The admin area. Mounted at /api/admin.
// Every route: logged in (401 otherwise) AND an admin (403 otherwise).
// An admin with a store_id manages only that store (middleware/storeScope.ts).
export const adminRoutes = Router();
adminRoutes.use(authenticate, authorize('admin'));

/** Product photo uploads: kept in memory (max 1 MB), then stored in PostgreSQL. */
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_IMAGE_BYTES, files: 1 } });

adminRoutes.get('/live', orderController.live);

// ---- Stores ----
adminRoutes.get('/stores', storeController.list);
adminRoutes.post('/stores', headOfficeOnly, validate({ body: NewStoreBody }), storeController.create);
adminRoutes.patch('/stores/:id', headOfficeOnly, validate({ params: IdParams, body: StorePatchBody }), storeController.update);

// ---- Inventory and delivery slots ----
adminRoutes.get(
  '/stores/:storeId/inventory',
  validate({ params: StoreIdParams, query: InventoryQuery }),
  ownStoreOnly,
  inventoryController.list,
);
adminRoutes.patch(
  '/stores/:storeId/inventory/:productId',
  validate({ params: InventoryParams, body: InventoryPatchBody }),
  ownStoreOnly,
  inventoryController.update,
);
adminRoutes.post(
  '/stores/:storeId/slots',
  validate({ params: StoreIdParams, body: NewSlotBody }),
  ownStoreOnly,
  inventoryController.addSlot,
);

// ---- Product photos ----
adminRoutes.post('/products/:id/image', headOfficeOnly, imageUpload.single('image'), validate({ params: IdParams }), imageController.upload);
adminRoutes.delete('/products/:id/image', headOfficeOnly, validate({ params: IdParams }), imageController.remove);

// ---- Orders ----
adminRoutes.get('/orders', validate({ query: AdminOrdersQuery }), orderController.list);
adminRoutes.get('/orders/:id', validate({ params: IdParams }), orderController.get);
adminRoutes.patch('/orders/:id/status', validate({ params: IdParams, body: OrderStatusBody }), orderController.changeStatus);

// ---- Riders ----
adminRoutes.get('/riders', riderController.list);
adminRoutes.post('/riders', validate({ body: NewRiderBody }), riderController.add);
adminRoutes.delete('/riders/:id', validate({ params: IdParams }), riderController.remove);

// ---- Reports ----
adminRoutes.get('/reports/sales', validate({ query: SalesQuery }), reportController.sales);
adminRoutes.get('/reports/top-products', validate({ query: TopProductsQuery }), reportController.topProducts);
adminRoutes.get('/reports/slots', validate({ query: SlotsReportQuery }), reportController.slots);
