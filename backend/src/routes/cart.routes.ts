import { Router } from 'express';
import * as cartController from '../controllers/cart.controller.js';
import { authenticate } from '../middleware/authenticate.js';
import { noStore } from '../middleware/requestGuards.js';
import { validate } from '../middleware/validate.js';
import { AddItemBody, CartItemParams, MergeBody, QuantityBody, ValidateCartBody } from '../validators/cart.validator.js';

// The persistent cart. Mounted at /api/cart: logged-in customers only, their own cart.
export const cartRoutes = Router();
cartRoutes.use(authenticate, noStore);

cartRoutes.get('/', cartController.get);
cartRoutes.delete('/', cartController.clear);
cartRoutes.post('/items', validate({ body: AddItemBody }), cartController.addItem);
cartRoutes.patch('/items/:itemId', validate({ params: CartItemParams, body: QuantityBody }), cartController.setQuantity);
cartRoutes.delete('/items/:itemId', validate({ params: CartItemParams }), cartController.removeItem);
cartRoutes.post('/merge', validate({ body: MergeBody }), cartController.merge);
cartRoutes.post('/validate', validate({ body: ValidateCartBody }), cartController.validate);
