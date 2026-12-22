import { pool, type Queryable } from '../database/pool.js';
import { escapeLike } from './catalog.repository.js';

// store_inventory: one row per (store, product) with that store's price and stock.

/** Fresh stock and price for a handful of products (one primary-key lookup). */
export async function stockFor(storeId: number, productIds: string[]) {
  if (!productIds.length) return [];
  const { rows } = await pool.query(
    `SELECT product_id, stock, price_paise FROM store_inventory
      WHERE store_id = $1 AND product_id = ANY($2::bigint[])`,
    [storeId, productIds],
  );
  return rows as { product_id: string; stock: number; price_paise: number }[];
}

export async function findOne(db: Queryable, storeId: number, productId: number) {
  const { rows } = await db.query(
    'SELECT price_paise, stock, is_listed FROM store_inventory WHERE store_id = $1 AND product_id = $2',
    [storeId, productId],
  );
  return rows[0] as { price_paise: number; stock: number; is_listed: boolean } | undefined;
}

/** Several products at once, with their names (for merging a guest cart). */
export async function findManyWithNames(db: Queryable, storeId: number, productIds: number[]) {
  const { rows } = await db.query(
    `SELECT si.product_id, si.price_paise, si.is_listed, p.name
       FROM store_inventory si JOIN products p ON p.id = si.product_id
      WHERE si.store_id = $1 AND si.product_id = ANY($2::bigint[])`,
    [storeId, productIds],
  );
  return rows as { product_id: string; price_paise: number; is_listed: boolean; name: string }[];
}

/**
 * Takes stock ATOMICALLY: "stock >= qty" is checked INSIDE the UPDATE, so there is
 * no gap between checking and writing for another request to slip into.
 * Returns null when there isn't enough (or the product isn't listed).
 */
export async function takeStock(db: Queryable, storeId: number, productId: number, quantity: number) {
  const r = await db.query(
    `UPDATE store_inventory
        SET stock = stock - $3, updated_at = now()
      WHERE store_id = $1 AND product_id = $2 AND is_listed AND stock >= $3
      RETURNING price_paise, stock`,
    [storeId, productId, quantity],
  );
  return (r.rows[0] as { price_paise: number; stock: number } | undefined) ?? null;
}

/** Gives stock back (a cancelled order). Returns the new stock, or null if the row is gone. */
export async function returnStock(db: Queryable, storeId: number | string, productId: number | string, quantity: number) {
  const r = await db.query(
    `UPDATE store_inventory SET stock = stock + $3, updated_at = now()
      WHERE store_id = $1 AND product_id = $2 RETURNING stock`,
    [storeId, productId, quantity],
  );
  return (r.rows[0]?.stock as number | undefined) ?? null;
}

// ---- Admin ------------------------------------------------------------------

export async function adminList(f: { storeId: number; q?: string; lowStockBelow?: number; afterId: number; limit: number }) {
  const params: unknown[] = [f.storeId, f.afterId, f.limit + 1];
  const where = ['si.store_id = $1', 'si.product_id > $2'];
  if (f.q) {
    params.push(`%${escapeLike(f.q)}%`);
    where.push(`p.name ILIKE $${params.length}`);
  }
  if (f.lowStockBelow) {
    params.push(f.lowStockBelow);
    where.push(`si.stock < $${params.length}`);
  }
  const { rows } = await pool.query(
    `SELECT si.product_id, p.name, p.unit, p.image_url, c.name AS category,
            si.price_paise, si.stock, si.is_listed, si.updated_at
       FROM store_inventory si
       JOIN products p   ON p.id = si.product_id
       JOIN categories c ON c.id = p.category_id
      WHERE ${where.join(' AND ')}
      ORDER BY si.product_id
      LIMIT $3`,
    params,
  );
  return rows;
}

/** Price / listing / RELATIVE stock change. Throws check_violation (23514) if stock would go below 0. */
export async function adminPatch(
  storeId: number,
  productId: number,
  p: { pricePaise?: number; isListed?: boolean; adjustStockBy?: number },
) {
  const { rows } = await pool.query(
    `UPDATE store_inventory
        SET price_paise = COALESCE($3, price_paise),
            is_listed   = COALESCE($4, is_listed),
            stock       = stock + COALESCE($5, 0),
            updated_at  = now()
      WHERE store_id = $1 AND product_id = $2
      RETURNING product_id, price_paise, stock, is_listed, updated_at`,
    [storeId, productId, p.pricePaise ?? null, p.isListed ?? null, p.adjustStockBy ?? null],
  );
  return rows[0] as
    | { product_id: string; price_paise: number; stock: number; is_listed: boolean; updated_at: Date }
    | undefined;
}
