import { pool } from '../database/pool.js';
import { config } from '../config/env.js';
import { bumpCatalogVersion } from '../cache/redisCache.js';
import * as idempotencyRepository from '../repositories/idempotency.repository.js';
import * as slotRepository from '../repositories/slot.repository.js';
import * as storeRepository from '../repositories/store.repository.js';
import { createMissingAccounts } from '../services/demo.service.js';
import type { Job } from './jobRunner.js';

/**
 * Idempotency keys only need to live long enough to catch retries. After 24 h
 * they're deleted, in small batches so a huge backlog never holds locks for long.
 * (idx_idempotency_created makes finding old keys cheap.)
 */
export const cleanupIdempotencyKeys: Job = {
  name: 'cleanup-idempotency-keys',
  everyMs: 60 * 60 * 1000, // hourly
  lockId: 7_320_001,
  async run() {
    let total = 0;
    for (;;) {
      const deleted = await idempotencyRepository.deleteOldBatch();
      total += deleted;
      if (!deleted || deleted < 5000) break;
    }
    return total ? `deleted ${total} keys older than 24 h` : undefined;
  },
};

/** Keeps every store bookable, so a demo that runs for weeks never shows "no slots". */
export const keepSlotsOpen: Job = {
  name: 'keep-slots-open',
  everyMs: 60 * 60 * 1000, // hourly
  lockId: 7_320_005,
  async run() {
    if (!config.AUTO_SLOTS) return;
    const n = await slotRepository.openForNextTwoDays(pool);
    return n ? `opened ${n} delivery slots` : undefined;
  },
};

/**
 * Stocks stores that have no products yet (stores added by a migration to an existing
 * database). Runs soon after start-up, in the background, so a deploy isn't held up by
 * inserting ~30,000 inventory rows per store.
 */
export const stockNewStores: Job = {
  name: 'stock-new-stores',
  everyMs: 10 * 60 * 1000,
  lockId: 7_320_006,
  async run() {
    const stores = await storeRepository.listUnstocked();
    for (const s of stores) {
      const n = await storeRepository.stockStore(pool, s.id);
      await slotRepository.openForNextTwoDays(pool, Number(s.id));
      await bumpCatalogVersion(Number(s.id));
      console.log(`[job stock-new-stores] ${s.name}: ${n} products`);
    }
    return stores.length ? `stocked ${stores.length} new stores` : undefined;
  },
};

/** Demo mode: gives every store (new ones too) its random customers, admins and riders. */
export const createDemoAccounts: Job = {
  name: 'create-demo-accounts',
  everyMs: 60 * 1000,
  lockId: 7_320_007,
  async run() {
    if (!config.DEMO_LOGIN) return;
    const n = await createMissingAccounts();
    return n ? `added ${n} demo accounts` : undefined;
  },
};
