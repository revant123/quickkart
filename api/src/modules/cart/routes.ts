import { Router } from 'express';
import { z } from 'zod';
import { MAX_QTY, addItem, clearCart, getCart, mergeGuestCart, removeItem, setQuantity, validateCart } from './service.js';

// Every route here needs a logged-in customer (mounted behind requireAuth in app.ts).
// The cart is private and changes constantly, so browsers and proxies must never cache it.
export const cartRouter = Router();
cartRouter.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

const Positive = z.number().int().positive();
const Quantity = z.number().int().min(1).max(MAX_QTY);
const ItemId = z.coerce.number().int().positive();

const AddBody = z.object({
  storeId: Positive,
  productId: Positive,
  quantity: Quantity.default(1),
});
const QuantityBody = z.object({ quantity: Quantity });
const MergeBody = z.object({
  mergeId: z.uuid(), // one id per guest cart, so a retried merge is harmless
  storeId: Positive,
  items: z.array(z.object({ productId: Positive, quantity: Quantity })).max(50),
});
const ValidateBody = z.object({ acknowledgePrices: z.boolean().default(false) });

// GET /api/cart -> the cart with today's prices and stock (revalidates on every read)
cartRouter.get('/', async (req, res) => {
  res.json(await getCart(req.user!.id));
});

// POST /api/cart/items { storeId, productId, quantity? } -> the updated cart
cartRouter.post('/items', async (req, res) => {
  const body = AddBody.parse(req.body);
  res.json(await addItem(req.user!.id, body));
});

// PATCH /api/cart/items/:itemId { quantity } -> the updated cart
cartRouter.patch('/items/:itemId', async (req, res) => {
  const itemId = ItemId.parse(req.params.itemId);
  const body = QuantityBody.parse(req.body);
  res.json(await setQuantity(req.user!.id, itemId, body.quantity));
});

// DELETE /api/cart/items/:itemId -> the updated cart
cartRouter.delete('/items/:itemId', async (req, res) => {
  const itemId = ItemId.parse(req.params.itemId);
  res.json(await removeItem(req.user!.id, itemId));
});

// DELETE /api/cart -> an empty cart
cartRouter.delete('/', async (req, res) => {
  res.json(await clearCart(req.user!.id));
});

// POST /api/cart/merge { mergeId, storeId, items } -> { cart, skipped, replayed }
cartRouter.post('/merge', async (req, res) => {
  const body = MergeBody.parse(req.body);
  res.json(await mergeGuestCart(req.user!.id, body));
});

// POST /api/cart/validate { acknowledgePrices? } -> the revalidated cart
cartRouter.post('/validate', async (req, res) => {
  const body = ValidateBody.parse(req.body ?? {});
  res.json(await validateCart(req.user!.id, body.acknowledgePrices));
});
