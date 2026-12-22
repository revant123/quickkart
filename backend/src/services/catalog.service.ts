import { z } from 'zod';
import { pool } from '../database/pool.js';
import { HttpError } from '../utils/httpError.js';
import { cached, catalogVersion } from '../cache/redisCache.js';
import { stockView } from '../realtime/liveUpdates.js';
import * as catalogRepository from '../repositories/catalog.repository.js';
import * as inventoryRepository from '../repositories/inventory.repository.js';
import * as slotRepository from '../repositories/slot.repository.js';
import * as storeRepository from '../repositories/store.repository.js';
import type { ProductQueryInput } from '../validators/catalog.validator.js';

export const listStores = () => storeRepository.listActive();
export const listCategories = () => catalogRepository.listCategories();

/** 404 unless the store exists and is active. */
export async function assertStoreActive(storeId: number) {
  if (!(await storeRepository.isActive(pool, storeId))) throw new HttpError(404, 'store_not_found');
}

export async function listSlots(storeId: number) {
  await assertStoreActive(storeId);
  return slotRepository.listOpen(storeId);
}

// ---------------------------------------------------------------------------
// Product search + filter + KEYSET pagination.
//   Offset pagination (OFFSET 10000) makes the database read and throw away
//   10,000 rows, and shows duplicates if rows are inserted while scrolling.
//   Keyset pagination remembers the last row seen and asks for rows AFTER it,
//   so every page costs the same.
//
// Two orders:
//   searching (q given) -> A to Z by (name, id); `id` breaks ties between equal names
//   browsing  (no q)    -> catalogue order by product id, which mixes aisles and
//                          products, and walks the store_inventory primary key index
// ---------------------------------------------------------------------------

// name is only present for search cursors
const Cursor = z.object({ id: z.string(), name: z.string().optional() });
type Cursor = z.infer<typeof Cursor>;

const encodeCursor = (c: Cursor) => Buffer.from(JSON.stringify(c)).toString('base64url');

function decodeCursor(s: string): Cursor {
  try {
    return Cursor.parse(JSON.parse(Buffer.from(s, 'base64url').toString('utf8')));
  } catch {
    throw new HttpError(400, 'bad_cursor');
  }
}

/**
 * One page of products. Cache-aside (see cache/redisCache.ts): the key holds every
 * input that changes the answer, plus the store's catalog version (bumped when an
 * admin edits stock).
 */
export async function listProducts(storeId: number, query: ProductQueryInput) {
  const version = await catalogVersion(storeId);
  const key = `catalog:${storeId}:v${version}:${JSON.stringify(query)}`;
  const { value, status } = await cached(key, () => loadProducts(storeId, query));

  // The cache holds the EXPENSIVE part (search, filter, sort). Stock and price
  // change every second, so they're read fresh for just these ~24 rows: one
  // primary-key lookup. The page is never stale about what you can buy.
  const fresh = await inventoryRepository.stockFor(storeId, value.items.map((p: { id: string }) => p.id));
  const byId = new Map(fresh.map((r) => [String(r.product_id), r]));
  const items = value.items.map((p: { id: string }) => {
    const f = byId.get(String(p.id));
    return f ? { ...p, price_paise: f.price_paise, ...stockView(f.stock) } : p;
  });
  return { page: { ...value, items }, cacheStatus: status };
}

async function loadProducts(storeId: number, { q, category, limit, cursor }: ProductQueryInput) {
  await assertStoreActive(storeId);
  const byName = Boolean(q);
  let after: Cursor | undefined;
  if (cursor) {
    after = decodeCursor(cursor);
    if (byName && after.name === undefined) throw new HttpError(400, 'bad_cursor');
  }

  const rows = await catalogRepository.searchProducts({ storeId, q, category, after, byName, limit });
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  // Never expose exact stock: in/out, plus a count only when it's low
  const items = page.map(({ stock, ...p }) => ({ ...p, ...stockView(stock) }));
  return {
    items,
    nextCursor:
      hasMore && last
        ? encodeCursor(byName ? { id: String(last.id), name: last.name } : { id: String(last.id) })
        : null,
  };
}
