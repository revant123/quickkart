import type { Queryable } from '../database/pool.js';
import { MAX_QTY } from '../config/constants.js';

// carts (one per customer) and cart_items (one row per product in it).

export type CartRow = {
  store_id: string | null; item_id: string | null; product_id: string | null; quantity: number | null;
  price_seen_paise: number | null; name: string | null; unit: string | null; image_url: string | null;
  category: string | null; price_paise: number | null; stock: number | null; is_listed: boolean | null;
};

/**
 * The cart with LIVE prices and stock for each line, in one query.
 * LEFT JOINs: an empty cart still returns its row, and a product the store
 * no longer sells still returns its line (with no store_inventory match).
 */
export async function findWithLivePrices(db: Queryable, userId: number): Promise<CartRow[]> {
  const { rows } = await db.query(
    `SELECT ca.store_id, ci.id AS item_id, ci.product_id, ci.quantity, ci.price_seen_paise,
            p.name, p.unit, p.image_url, c.slug AS category,
            si.price_paise, si.stock, si.is_listed
       FROM carts ca
       LEFT JOIN cart_items ci       ON ci.cart_id = ca.id
       LEFT JOIN products p          ON p.id = ci.product_id
       LEFT JOIN categories c        ON c.id = p.category_id
       LEFT JOIN store_inventory si  ON si.store_id = ca.store_id AND si.product_id = ci.product_id
      WHERE ca.user_id = $1
      ORDER BY ci.added_at, ci.id`,
    [userId],
  );
  return rows;
}

export async function insertIfMissing(db: Queryable, userId: number) {
  await db.query('INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
}

/** Locks the customer's cart row until the transaction ends. Null if there is no cart. */
export async function lock(db: Queryable, userId: number) {
  const { rows } = await db.query('SELECT id, store_id FROM carts WHERE user_id = $1 FOR UPDATE', [userId]);
  return rows[0] ? { id: rows[0].id as string, storeId: rows[0].store_id as string | null } : null;
}

export async function setStore(db: Queryable, cartId: string, storeId: number | null) {
  await db.query('UPDATE carts SET store_id = $2, updated_at = now() WHERE id = $1', [cartId, storeId]);
}

export async function deleteAllItems(db: Queryable, cartId: string) {
  await db.query('DELETE FROM cart_items WHERE cart_id = $1', [cartId]);
}

export async function hasItems(db: Queryable, cartId: string) {
  const { rows } = await db.query('SELECT 1 FROM cart_items WHERE cart_id = $1 LIMIT 1', [cartId]);
  return rows.length > 0;
}

/**
 * Adds a product, or adds to its quantity, capped at MAX_QTY. The database
 * enforces "one row per product" (uniq_cart_product), so two concurrent adds
 * can't create duplicate lines.
 */
export async function upsertItem(db: Queryable, cartId: string, productId: number, quantity: number, priceSeen: number) {
  await db.query(
    `INSERT INTO cart_items (cart_id, product_id, quantity, price_seen_paise)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (cart_id, product_id) DO UPDATE
       SET quantity = LEAST(${MAX_QTY}, cart_items.quantity + EXCLUDED.quantity), updated_at = now()`,
    [cartId, productId, quantity, priceSeen],
  );
}

/** Only the customer's own line can match: someone else's item id updates nothing. */
export async function setItemQuantity(db: Queryable, userId: number, itemId: number, quantity: number) {
  const { rowCount } = await db.query(
    `UPDATE cart_items ci SET quantity = $3, updated_at = now()
       FROM carts ca
      WHERE ci.id = $2 AND ci.cart_id = ca.id AND ca.user_id = $1`,
    [userId, itemId, quantity],
  );
  return rowCount !== 0;
}

export async function deleteItem(db: Queryable, userId: number, itemId: number) {
  const { rowCount } = await db.query(
    `DELETE FROM cart_items ci USING carts ca
      WHERE ci.id = $2 AND ci.cart_id = ca.id AND ca.user_id = $1`,
    [userId, itemId],
  );
  return rowCount !== 0;
}

/** The customer accepts today's prices: "price changed" stops showing. */
export async function acceptCurrentPrices(db: Queryable, cartId: string, storeId: string) {
  await db.query(
    `UPDATE cart_items ci SET price_seen_paise = si.price_paise, updated_at = now()
       FROM store_inventory si
      WHERE ci.cart_id = $1 AND si.store_id = $2 AND si.product_id = ci.product_id`,
    [cartId, storeId],
  );
}

/** Claims a guest-cart merge id. False if this merge already happened (a retry). */
export async function claimMerge(db: Queryable, userId: number, mergeId: string) {
  const claim = await db.query(
    'INSERT INTO cart_merges (user_id, merge_id) VALUES ($1, $2) ON CONFLICT (user_id, merge_id) DO NOTHING',
    [userId, mergeId],
  );
  return claim.rowCount !== 0;
}

/** The lines just ordered leave the cart (lines added since then are kept). */
export async function deleteOrderedLines(db: Queryable, userId: number, storeId: number, productIds: number[]) {
  await db.query(
    `DELETE FROM cart_items ci USING carts ca
      WHERE ci.cart_id = ca.id AND ca.user_id = $1 AND ca.store_id = $2
        AND ci.product_id = ANY($3::bigint[])`,
    [userId, storeId, productIds],
  );
}
