import { Router } from 'express';
import * as riderController from '../controllers/rider.controller.js';
import { authenticate } from '../middleware/authenticate.js';
import { authorize } from '../middleware/authorize.js';
import { validate } from '../middleware/validate.js';
import { IdParams } from '../validators/common.validator.js';

// The rider's phone. Mounted at /api/rider: logged in (401) AND a rider (403).
export const riderRoutes = Router();
riderRoutes.use(authenticate, authorize('rider'));

riderRoutes.get('/orders', riderController.board);
riderRoutes.get('/live', riderController.live);
riderRoutes.post('/orders/:id/pickup', validate({ params: IdParams }), riderController.pickUp);
riderRoutes.post('/orders/:id/deliver', validate({ params: IdParams }), riderController.deliver);
