import { pool } from '../database/pool.js';
import { HttpError, PG } from '../utils/httpError.js';
import { bumpCatalogVersion } from '../cache/redisCache.js';
import { notifyLive } from '../realtime/liveUpdates.js';
import * as inventoryRepository from '../repositories/inventory.repository.js';
import * as slotRepository from '../repositories/slot.repository.js';
import * as storeRepository from '../repositories/store.repository.js';

// Admin: a store's stock, prices and delivery slots.

/** 404 unless the store exists (active or not: admins manage closed stores too). */
export async function assertStoreExists(storeId: number) {
  if (!(await storeRepository.exists(storeId))) throw new HttpError(404, 'store_not_found');
}

/** Keyset-paginated by product id. */
export async function list(storeId: number, f: { q?: string; lowStockBelow?: number; afterId: number; limit: number }) {
  await assertStoreExists(storeId);
  const rows = await inventoryRepository.adminList({ storeId, ...f });
  const hasMore = rows.length > f.limit;
  const items = rows.slice(0, f.limit);
  return { items, nextAfterId: hasMore ? Number(items.at(-1).product_id) : null };
}

/** 404 inventory_not_found | 409 stock_would_go_negative */
export async function update(
  storeId: number,
  productId: number,
  patch: { pricePaise?: number; isListed?: boolean; adjustStockBy?: number },
) {
  try {
    const row = await inventoryRepository.adminPatch(storeId, productId, patch);
    if (!row) throw new HttpError(404, 'inventory_not_found');
    await bumpCatalogVersion(storeId); // shop pages for this store show the change at once
    await notifyLive(pool, {
      type: 'stock',
      storeId,
      items: [{ productId, stock: row.stock, pricePaise: row.price_paise, listed: row.is_listed }],
    });
    return row;
  } catch (e: any) {
    // CHECK (stock >= 0) refused it
    if (e.code === PG.CHECK_VIOLATION) throw new HttpError(409, 'stock_would_go_negative');
    throw e;
  }
}

/** 400 slot_in_past | 404 | 409 slot_exists */
export async function addSlot(storeId: number, s: { startsAt: Date; durationMinutes: number; capacity: number }) {
  if (s.startsAt.getTime() <= Date.now()) throw new HttpError(400, 'slot_in_past');
  await assertStoreExists(storeId);
  try {
    const slot = await slotRepository.insert(storeId, s);
    await notifyLive(pool, { type: 'slot', storeId, slotId: Number(slot.id), free: slot.capacity });
    return slot;
  } catch (e: any) {
    if (e.code === PG.UNIQUE_VIOLATION) throw new HttpError(409, 'slot_exists'); // unique (store_id, starts_at)
    throw e;
  }
}
