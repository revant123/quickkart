import { pool } from '../database/pool.js';

/** The built-in photo for a sample product's kind, or null. Same rule as migrations 0003 + 0005. */
const DEFAULT_PHOTO_SQL = `CASE WHEN substring(name from ' ([a-z]+) [0-9]+$') IS NOT NULL
  THEN '/img/products/' || substring(name from ' ([a-z]+) [0-9]+$') || '.webp' END`;

export async function find(productId: number) {
  const { rows } = await pool.query('SELECT content_type, data FROM product_images WHERE product_id = $1', [productId]);
  return rows[0] as { content_type: string; data: Buffer } | undefined;
}

export async function upsert(productId: number, contentType: string, data: Buffer) {
  await pool.query(
    `INSERT INTO product_images (product_id, content_type, data) VALUES ($1, $2, $3)
     ON CONFLICT (product_id) DO UPDATE
       SET content_type = EXCLUDED.content_type, data = EXCLUDED.data, updated_at = now()`,
    [productId, contentType, data],
  );
}

export async function remove(productId: number) {
  await pool.query('DELETE FROM product_images WHERE product_id = $1', [productId]);
}

export async function setProductImageUrl(productId: number, imageUrl: string) {
  await pool.query('UPDATE products SET image_url = $2 WHERE id = $1', [productId, imageUrl]);
}

/** Back to the built-in photo (or none). Undefined if the product doesn't exist. */
export async function resetProductImageUrl(productId: number) {
  const { rows } = await pool.query(
    `UPDATE products SET image_url = ${DEFAULT_PHOTO_SQL} WHERE id = $1 RETURNING image_url`,
    [productId],
  );
  return rows[0] as { image_url: string | null } | undefined;
}
