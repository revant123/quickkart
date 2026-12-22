import { Router } from 'express';
import * as addressController from '../controllers/address.controller.js';
import { authenticate } from '../middleware/authenticate.js';
import { validate } from '../middleware/validate.js';
import { IdParams } from '../validators/common.validator.js';
import { AddressBody, AddressPatchBody } from '../validators/location.validator.js';

// Saved addresses. Mounted at /api/me/addresses. Each customer sees only their own.
export const addressRoutes = Router();
addressRoutes.use(authenticate);

addressRoutes.get('/', addressController.list);
addressRoutes.post('/', validate({ body: AddressBody }), addressController.create);
addressRoutes.patch('/:id', validate({ params: IdParams, body: AddressPatchBody }), addressController.update);
addressRoutes.delete('/:id', validate({ params: IdParams }), addressController.remove);
