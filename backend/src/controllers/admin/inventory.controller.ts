import type { Request, Response } from 'express';
import * as inventoryService from '../../services/inventory.service.js';
import { bodyOf, paramsOf, queryOf } from '../../middleware/validate.js';
import { StoreIdParams } from '../../validators/common.validator.js';
import { InventoryParams, InventoryPatchBody, InventoryQuery, NewSlotBody } from '../../validators/admin.validator.js';

/** GET /api/admin/stores/:storeId/inventory?q=milk&lowStockBelow=5&afterId=0&limit=50 */
export async function list(req: Request, res: Response) {
  res.json(await inventoryService.list(paramsOf(req, StoreIdParams).storeId, queryOf(req, InventoryQuery)));
}

/** PATCH /api/admin/stores/:storeId/inventory/:productId { pricePaise?, isListed?, adjustStockBy? } */
export async function update(req: Request, res: Response) {
  const { storeId, productId } = paramsOf(req, InventoryParams);
  res.json(await inventoryService.update(storeId, productId, bodyOf(req, InventoryPatchBody)));
}

/** POST /api/admin/stores/:storeId/slots { startsAt, durationMinutes?, capacity } -> 201 */
export async function addSlot(req: Request, res: Response) {
  res.status(201).json(await inventoryService.addSlot(paramsOf(req, StoreIdParams).storeId, bodyOf(req, NewSlotBody)));
}
