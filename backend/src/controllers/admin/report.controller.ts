import type { Request, Response } from 'express';
import * as reportService from '../../services/report.service.js';
import { storeFor } from '../../middleware/storeScope.js';
import { queryOf } from '../../middleware/validate.js';
import { SalesQuery, SlotsReportQuery, TopProductsQuery } from '../../validators/admin.validator.js';

/** GET /api/admin/reports/sales?from=2026-10-01&to=2026-10-31 (default: last 7 days) */
export async function sales(req: Request, res: Response) {
  res.json(await reportService.sales({ ...queryOf(req, SalesQuery), storeId: storeFor(req.user!) }));
}

/** GET /api/admin/reports/top-products?storeId=1&days=7 -> 10 best sellers by units */
export async function topProducts(req: Request, res: Response) {
  const { storeId, days } = queryOf(req, TopProductsQuery);
  res.json(await reportService.topProducts(storeFor(req.user!, storeId)!, days));
}

/** GET /api/admin/reports/slots?storeId=1 -> booked vs capacity for the next 24 hours */
export async function slots(req: Request, res: Response) {
  res.json(await reportService.slotUtilisation(storeFor(req.user!, queryOf(req, SlotsReportQuery).storeId)!));
}
