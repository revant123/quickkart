import type { Request, Response } from 'express';
import * as orderService from '../../services/order.service.js';
import { openStream } from '../../realtime/liveUpdates.js';
import { bodyOf, paramsOf, queryOf } from '../../middleware/validate.js';
import { IdParams } from '../../validators/common.validator.js';
import { AdminOrdersQuery, OrderStatusBody } from '../../validators/admin.validator.js';

/** GET /api/admin/orders?storeId=1&status=PLACED */
export async function list(req: Request, res: Response) {
  res.json(await orderService.adminList(queryOf(req, AdminOrdersQuery)));
}

/** GET /api/admin/orders/:id -> any order, with items */
export async function get(req: Request, res: Response) {
  res.json(await orderService.getOrder(paramsOf(req, IdParams).id));
}

/** PATCH /api/admin/orders/:id/status { status } -> 200 | 404 | 409 illegal_transition */
export async function changeStatus(req: Request, res: Response) {
  res.json(await orderService.changeStatus(paramsOf(req, IdParams).id, bodyOf(req, OrderStatusBody).status));
}

/** GET /api/admin/live -> Server-Sent Events: every stock, slot and order change, all stores */
export function live(req: Request, res: Response) {
  openStream(req, res, (e) => ({ event: e.type, data: e }));
}
