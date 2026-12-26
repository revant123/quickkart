import type { Request, Response } from 'express';
import * as storeService from '../../services/store.service.js';
import { adminStore } from '../../middleware/storeScope.js';
import { bodyOf, paramsOf } from '../../middleware/validate.js';
import { IdParams } from '../../validators/common.validator.js';
import { NewStoreBody, StorePatchBody } from '../../validators/admin.validator.js';

/** GET /api/admin/stores -> every store (a store admin: their own), open or closed, with its product count */
export async function list(req: Request, res: Response) {
  res.json(await storeService.listAll(adminStore(req.user!)));
}

/** POST /api/admin/stores -> 201 new store, stocked and with slots | 404 pincode_unknown | 409 store_name_taken */
export async function create(req: Request, res: Response) {
  res.status(201).json(await storeService.create(bodyOf(req, NewStoreBody)));
}

/** PATCH /api/admin/stores/:id -> 200 | 404 */
export async function update(req: Request, res: Response) {
  res.json(await storeService.update(paramsOf(req, IdParams).id, bodyOf(req, StorePatchBody)));
}
