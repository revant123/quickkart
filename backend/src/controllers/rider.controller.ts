import type { Request, Response } from 'express';
import * as riderService from '../services/rider.service.js';
import { openStream } from '../realtime/liveUpdates.js';
import { paramsOf } from '../middleware/validate.js';
import { IdParams } from '../validators/common.validator.js';

/** GET /api/rider/orders -> { store, ready: packed and untaken, mine: on my bike now } */
export async function board(req: Request, res: Response) {
  res.json(await riderService.board(req.user!));
}

/** GET /api/rider/live -> Server-Sent Events: order changes at my store */
export function live(req: Request, res: Response) {
  const storeId = req.user!.storeId;
  openStream(req, res, (e) =>
    e.type === 'order' && e.storeId === storeId ? { event: 'order', data: { orderId: e.orderId, status: e.status } } : null,
  );
}

/** POST /api/rider/orders/:id/pickup -> 200 | 409 already_taken (another rider won) */
export async function pickUp(req: Request, res: Response) {
  res.json(await riderService.pickUp(req.user!, paramsOf(req, IdParams).id));
}

/** POST /api/rider/orders/:id/deliver -> 200 | 404 not mine | 409 not out for delivery */
export async function deliver(req: Request, res: Response) {
  res.json(await riderService.deliver(req.user!, paramsOf(req, IdParams).id));
}
