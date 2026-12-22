import { expireUnpaid, refundDue } from '../services/payment.service.js';
import type { Job } from './jobRunner.js';

/** Cancels online orders whose payment didn't arrive in time, returning their stock and slot. */
export const expireUnpaidOrders: Job = {
  name: 'expire-unpaid-orders',
  everyMs: 30_000,
  lockId: 7_320_003,
  async run() {
    const n = await expireUnpaid();
    return n ? `cancelled ${n} unpaid orders` : undefined;
  },
};

/** Pays back cancelled orders that had been paid online. */
export const processRefunds: Job = {
  name: 'process-refunds',
  everyMs: 20_000,
  lockId: 7_320_004,
  async run() {
    const n = await refundDue();
    return n ? `refunded ${n} orders` : undefined;
  },
};
