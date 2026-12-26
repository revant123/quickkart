import { HttpError } from '../utils/httpError.js';
import * as reportRepository from '../repositories/report.repository.js';

const DAY = 24 * 60 * 60 * 1000;

/** Revenue per store per day. Default: the last 7 days. */
export function sales(q: { from?: Date; to?: Date; storeId?: number }) {
  const to = q.to ?? new Date(Date.now() + DAY);
  const from = q.from ?? new Date(to.getTime() - 8 * DAY);
  if (from >= to) throw new HttpError(400, 'from_must_be_before_to');
  return reportRepository.salesByStoreAndDay(from, to, q.storeId ?? null);
}

export const topProducts = (storeId: number, days: number) => reportRepository.topProducts(storeId, days);

export const slotUtilisation = (storeId: number) => reportRepository.slotUtilisation(storeId);
