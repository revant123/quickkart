import type { Job } from './jobRunner.js';
import { cleanupIdempotencyKeys, keepSlotsOpen, stockNewStores } from './maintenance.jobs.js';
import { expireUnpaidOrders, processRefunds } from './payment.jobs.js';
import { sendOutbox } from './notification.jobs.js';

export { runExclusive, startJobs, type Job } from './jobRunner.js';
export { cleanupIdempotencyKeys, keepSlotsOpen, stockNewStores, expireUnpaidOrders, processRefunds, sendOutbox };

/** Every job the server starts (server.ts). */
export const ALL_JOBS: Job[] = [
  cleanupIdempotencyKeys, stockNewStores, keepSlotsOpen, sendOutbox, expireUnpaidOrders, processRefunds,
];
