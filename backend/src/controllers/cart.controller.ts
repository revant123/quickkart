import type { Request, Response } from 'express';
import * as cartService from '../services/cart.service.js';
import { bodyOf, paramsOf } from '../middleware/validate.js';
import { AddItemBody, CartItemParams, MergeBody, QuantityBody, ValidateCartBody } from '../validators/cart.validator.js';

/** GET /api/cart -> the cart with today's prices and stock */
export async function get(req: Request, res: Response) {
  res.json(await cartService.getCart(req.user!.id));
}

/** POST /api/cart/items { storeId, productId, quantity? } */
export async function addItem(req: Request, res: Response) {
  res.json(await cartService.addItem(req.user!.id, bodyOf(req, AddItemBody)));
}

/** PATCH /api/cart/items/:itemId { quantity } */
export async function setQuantity(req: Request, res: Response) {
  const { itemId } = paramsOf(req, CartItemParams);
  res.json(await cartService.setQuantity(req.user!.id, itemId, bodyOf(req, QuantityBody).quantity));
}

/** DELETE /api/cart/items/:itemId */
export async function removeItem(req: Request, res: Response) {
  res.json(await cartService.removeItem(req.user!.id, paramsOf(req, CartItemParams).itemId));
}

/** DELETE /api/cart -> an empty cart */
export async function clear(req: Request, res: Response) {
  res.json(await cartService.clearCart(req.user!.id));
}

/** POST /api/cart/merge { mergeId, storeId, items } -> { cart, skipped, replayed } */
export async function merge(req: Request, res: Response) {
  res.json(await cartService.mergeGuestCart(req.user!.id, bodyOf(req, MergeBody)));
}

/** POST /api/cart/validate { acknowledgePrices? } */
export async function validate(req: Request, res: Response) {
  res.json(await cartService.validateCart(req.user!.id, bodyOf(req, ValidateCartBody).acknowledgePrices));
}
