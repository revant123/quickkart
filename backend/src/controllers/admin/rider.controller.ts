import type { Request, Response } from 'express';
import * as riderService from '../../services/rider.service.js';
import { adminStore, storeFor } from '../../middleware/storeScope.js';
import { bodyOf, paramsOf } from '../../middleware/validate.js';
import { IdParams } from '../../validators/common.validator.js';
import { NewRiderBody } from '../../validators/admin.validator.js';

/** GET /api/admin/riders -> every rider (a store admin: their store's) with their store and deliveries today */
export async function list(req: Request, res: Response) {
  res.json(await riderService.listRiders(adminStore(req.user!)));
}

/** POST /api/admin/riders { email, storeId } -> 200 | 404 user/store_not_found | 409 cannot_change_admin */
export async function add(req: Request, res: Response) {
  const { email, storeId } = bodyOf(req, NewRiderBody);
  res.json(await riderService.addRider(email, storeFor(req.user!, storeId)!));
}

/** DELETE /api/admin/riders/:id -> 204 back to customer | 409 rider_has_deliveries */
export async function remove(req: Request, res: Response) {
  await riderService.removeRider(paramsOf(req, IdParams).id, adminStore(req.user!));
  res.status(204).end();
}
