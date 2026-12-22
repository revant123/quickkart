import { z } from 'zod';
import { MAX_QTY } from '../config/constants.js';

const Positive = z.number().int().positive();
const Quantity = z.number().int().min(1).max(MAX_QTY);

export const CartItemParams = z.object({ itemId: z.coerce.number().int().positive() });

export const AddItemBody = z.object({
  storeId: Positive,
  productId: Positive,
  quantity: Quantity.default(1),
});

export const QuantityBody = z.object({ quantity: Quantity });

export const MergeBody = z.object({
  mergeId: z.uuid(), // one id per guest cart, so a retried merge is harmless
  storeId: Positive,
  items: z.array(z.object({ productId: Positive, quantity: Quantity })).max(50),
});

export const ValidateCartBody = z.object({ acknowledgePrices: z.boolean().default(false) });
