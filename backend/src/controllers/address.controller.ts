import type { Request, Response } from 'express';
import * as addressService from '../services/address.service.js';
import { bodyOf, paramsOf } from '../middleware/validate.js';
import { IdParams } from '../validators/common.validator.js';
import { AddressBody, AddressPatchBody } from '../validators/location.validator.js';

/** GET /api/me/addresses -> my addresses, default first */
export async function list(req: Request, res: Response) {
  res.json(await addressService.list(req.user!.id));
}

/** POST /api/me/addresses -> 201 | 404 pincode_unknown | 409 too_many_addresses */
export async function create(req: Request, res: Response) {
  res.status(201).json(await addressService.create(req.user!.id, bodyOf(req, AddressBody)));
}

/** PATCH /api/me/addresses/:id -> 200 | 404 */
export async function update(req: Request, res: Response) {
  res.json(await addressService.update(req.user!.id, paramsOf(req, IdParams).id, bodyOf(req, AddressPatchBody)));
}

/** DELETE /api/me/addresses/:id -> 204 | 404 */
export async function remove(req: Request, res: Response) {
  await addressService.remove(req.user!.id, paramsOf(req, IdParams).id);
  res.status(204).end();
}
