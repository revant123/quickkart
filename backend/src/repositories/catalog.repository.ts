import { pool } from '../database/pool.js';

export async function listCategories() {
  const { rows } = await pool.query('SELECT id, name, slug FROM categories ORDER BY name');
  return rows;
}

/** In LIKE patterns, % and _ are wildcards. Escape them so "100%" means the text "100%". */
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => '\\' + m);

export type ProductSearch = {
  storeId: number;
  q?: string;
  category?: string;
  /** Keyset cursor: rows AFTER this one. `name` only when sorting by name. */
  after?: { id: string; name?: string };
  /** Sort A to Z by (name, id) instead of catalogue order by product id. */
  byName: boolean;
  limit: number;
};

/**
 * One page of a store's listed products. Fetches `limit + 1` rows: if the extra
 * row comes back, there is a next page.
 *
 * Only these fixed SQL fragments are ever joined together.
 * Every user-supplied VALUE goes through a $n placeholder (no SQL injection).
 */
export async function searchProducts(s: ProductSearch) {
  const where = ['si.store_id = $1', 'si.is_listed'];
  const params: unknown[] = [s.storeId];
  const param = (value: unknown) => {
    params.push(value);
    return `$${params.length}`;
  };

  if (s.q) where.push(`p.name ILIKE ${param(`%${escapeLike(s.q)}%`)}`);
  if (s.category) where.push(`c.slug = ${param(s.category)}`);
  if (s.after) {
    if (s.byName) where.push(`(p.name, p.id) > (${param(s.after.name)}, ${param(s.after.id)})`);
    else where.push(`si.product_id > ${param(s.after.id)}`);
  }
  const limitParam = param(s.limit + 1);

  const { rows } = await pool.query(
    `SELECT p.id, p.name, p.unit, p.image_url, c.slug AS category,
            si.price_paise, si.stock
       FROM store_inventory si
       JOIN products   p ON p.id = si.product_id
       JOIN categories c ON c.id = p.category_id
      WHERE ${where.join(' AND ')}
      ORDER BY ${s.byName ? 'p.name, p.id' : 'si.product_id'}
      LIMIT ${limitParam}`,
    params,
  );
  return rows;
}

export async function productExists(productId: number) {
  const { rowCount } = await pool.query('SELECT 1 FROM products WHERE id = $1', [productId]);
  return Boolean(rowCount);
}
