import type { Request, Response } from 'express';
import * as orderService from '../../services/order.service.js';
import { openStream } from '../../realtime/liveUpdates.js';
import { adminStore, storeFor } from '../../middleware/storeScope.js';
import { bodyOf, paramsOf, queryOf } from '../../middleware/validate.js';
import { IdParams } from '../../validators/common.validator.js';
import { AdminOrdersQuery, OrderStatusBody } from '../../validators/admin.validator.js';

/** GET /api/admin/orders?storeId=1&status=PLACED */
export async function list(req: Request, res: Response) {
  const { storeId, status } = queryOf(req, AdminOrdersQuery);
  res.json(await orderService.adminList({ storeId: storeFor(req.user!, storeId), status }));
}

/** GET /api/admin/orders/:id -> any order (a store admin: of their store), with items */
export async function get(req: Request, res: Response) {
  res.json(await orderService.adminGet(paramsOf(req, IdParams).id, adminStore(req.user!)));
}

/** PATCH /api/admin/orders/:id/status { status } -> 200 | 404 | 409 illegal_transition */
export async function changeStatus(req: Request, res: Response) {
  const { id } = paramsOf(req, IdParams);
  res.json(await orderService.changeStatus(id, bodyOf(req, OrderStatusBody).status, adminStore(req.user!)));
}

/** GET /api/admin/live -> Server-Sent Events: every stock, slot and order change in the admin's stores */
export function live(req: Request, res: Response) {
  const own = adminStore(req.user!);
  openStream(req, res, (e) => (own === null || e.storeId === own ? { event: e.type, data: e } : null));
}
