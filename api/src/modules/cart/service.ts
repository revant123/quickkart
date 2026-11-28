import { pool, withTransaction, type Queryable } from '../../db.js';
import { HttpError } from '../../errors.js';

// ---------------------------------------------------------------------------
// The persistent cart. PostgreSQL is the source of truth for logged-in
// customers, so the cart survives logout, closing the browser, other devices
// and days away.
//
// Three rules shape everything here:
//   1. Adding to the cart NEVER reserves stock. Stock is only taken by the
//      order transaction (orders/placeOrder.ts), where it is checked atomically.
//   2. Prices and availability are always read from store_inventory on every
//      read, so the customer sees today's values, never the ones from when
//      they added the item. Only the price the customer last accepted is stored
//      (price_seen_paise), so a changed price can be shown as a change.
//   3. Every mutation locks the customer's cart row first (SELECT ... FOR UPDATE).
//      Two tabs or devices changing the same cart run one after the other
//      instead of overwriting each other.
// ---------------------------------------------------------------------------

/** The most units of one product per cart. Matches the checkout limit. */
export const MAX_QTY = 20;

export type ItemStatus = 'ok' | 'limited' | 'out_of_stock' | 'unavailable';

export type CartItemView = {
  itemId: number;
  productId: number;
  name: string;
  unit: string;
  category: string;
  imageUrl: string | null;
  quantity: number;
  /** Current price at this store (paise). The price the order will be charged. */
  pricePaise: number;
  /** The price the customer last accepted (paise). */
  pricePaiseSeen: number;
  priceChanged: boolean;
  lineTotalPaise: number;
  /** Units in stock right now. null when the product is no longer sold here. */
  availableQty: number | null;
  status: ItemStatus;
};

export type CartView = {
  storeId: number | null;
  items: CartItemView[];
  summary: {
    /** Units across all lines (what the header badge shows). */
    itemCount: number;
    /** Current total of the lines that can still be bought. */
    subtotalPaise: number;
    /** False while any line is out of stock, limited or unavailable. */
    canCheckout: boolean;
    issueCount: number;
  };
};

export type SkippedItem = {
  productId: number;
  name: string | null;
  reason: 'not_available' | 'other_store';
};

/** Works out one line's status from the store's current stock and listing. */
export function itemStatus(row: { stock: number | null; is_listed: boolean | null; quantity: number }): {
  status: ItemStatus;
  availableQty: number | null;
} {
  if (row.stock === null || !row.is_listed) return { status: 'unavailable', availableQty: null };
  if (row.stock === 0) return { status: 'out_of_stock', availableQty: 0 };
  if (row.stock < row.quantity) return { status: 'limited', availableQty: row.stock };
  return { status: 'ok', availableQty: row.stock };
}

// One query returns the cart with live prices and stock for each line.
// LEFT JOINs: an empty cart still returns its row, and a product the store
// no longer sells still returns its line (with no store_inventory match).
const VIEW_SQL = `
  SELECT ca.store_id, ci.id AS item_id, ci.product_id, ci.quantity, ci.price_seen_paise,
         p.name, p.unit, p.image_url, c.slug AS category,
         si.price_paise, si.stock, si.is_listed
    FROM carts ca
    LEFT JOIN cart_items ci       ON ci.cart_id = ca.id
    LEFT JOIN products p          ON p.id = ci.product_id
    LEFT JOIN categories c        ON c.id = p.category_id
    LEFT JOIN store_inventory si  ON si.store_id = ca.store_id AND si.product_id = ci.product_id
   WHERE ca.user_id = $1
   ORDER BY ci.added_at, ci.id`;

/** Reads the cart as the customer should see it right now. Changes nothing. */
export async function loadCart(db: Queryable, userId: number): Promise<CartView> {
  const { rows } = await db.query(VIEW_SQL, [userId]);
  const storeId = rows[0]?.store_id != null ? Number(rows[0].store_id) : null;

  const items: CartItemView[] = rows
    .filter((r) => r.item_id != null)
    .map((r) => {
      const quantity = Number(r.quantity);
      const { status, availableQty } = itemStatus({
        stock: r.stock === null ? null : Number(r.stock),
        is_listed: r.is_listed,
        quantity,
      });
      const pricePaise = r.price_paise === null ? Number(r.price_seen_paise) : Number(r.price_paise);
      return {
        itemId: Number(r.item_id),
        productId: Number(r.product_id),
        name: r.name,
        unit: r.unit,
        category: r.category,
        imageUrl: r.image_url,
        quantity,
        pricePaise,
        pricePaiseSeen: Number(r.price_seen_paise),
        priceChanged: status !== 'unavailable' && pricePaise !== Number(r.price_seen_paise),
        lineTotalPaise: quantity * pricePaise,
        availableQty,
        status,
      };
    });

  const purchasable = items.filter((i) => i.status !== 'out_of_stock' && i.status !== 'unavailable');
  const issueCount = items.filter((i) => i.status !== 'ok').length;
  return {
    storeId,
    items,
    summary: {
      itemCount: items.reduce((n, i) => n + i.quantity, 0),
      subtotalPaise: purchasable.reduce((n, i) => n + i.lineTotalPaise, 0),
      canCheckout: items.length > 0 && issueCount === 0,
      issueCount,
    },
  };
}

/** Creates the customer's cart if it doesn't exist yet. Must run in a transaction. */
async function ensureCart(db: Queryable, userId: number): Promise<{ id: string; storeId: string | null }> {
  await db.query('INSERT INTO carts (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING', [userId]);
  const cart = await lockCart(db, userId);
  if (!cart) throw new Error('cart row missing right after insert'); // cannot happen: the row was just ensured
  return cart;
}

/** Locks the customer's cart row until the transaction ends. Null if there is no cart. */
async function lockCart(db: Queryable, userId: number) {
  const { rows } = await db.query('SELECT id, store_id FROM carts WHERE user_id = $1 FOR UPDATE', [userId]);
  return rows[0] ? { id: rows[0].id as string, storeId: rows[0].store_id as string | null } : null;
}

async function assertStoreActive(db: Queryable, storeId: number) {
  const { rowCount } = await db.query('SELECT 1 FROM stores WHERE id = $1 AND is_active', [storeId]);
  if (rowCount === 0) throw new HttpError(404, 'store_not_found');
}

// ---- Reads ------------------------------------------------------------------

export function getCart(userId: number) {
  return loadCart(pool, userId);
}

// ---- Writes -----------------------------------------------------------------

/**
 * Adds a product (or adds to its quantity). Checks the store sells it and has
 * stock to show, but does NOT reserve stock. If the cart holds items from a
 * different store, the cart starts again from this store, because each store
 * has its own stock and prices.
 */
export function addItem(userId: number, input: { storeId: number; productId: number; quantity: number }) {
  return withTransaction(async (db) => {
    await assertStoreActive(db, input.storeId);
    const cart = await ensureCart(db, userId);

    const { rows } = await db.query(
      'SELECT price_paise, stock, is_listed FROM store_inventory WHERE store_id = $1 AND product_id = $2',
      [input.storeId, input.productId],
    );
    if (!rows[0] || !rows[0].is_listed) throw new HttpError(409, 'product_not_available');
    if (rows[0].stock === 0) throw new HttpError(409, 'out_of_stock', { productId: input.productId });

    if (cart.storeId !== null && cart.storeId !== String(input.storeId)) {
      await db.query('DELETE FROM cart_items WHERE cart_id = $1', [cart.id]);
    }
    await db.query('UPDATE carts SET store_id = $2, updated_at = now() WHERE id = $1', [cart.id, input.storeId]);

    // Adding a product already in the cart adds to its quantity, capped at MAX_QTY.
    // The database enforces "one row per product" (uniq_cart_product), so two
    // concurrent adds can't create duplicate lines.
    await db.query(
      `INSERT INTO cart_items (cart_id, product_id, quantity, price_seen_paise)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (cart_id, product_id) DO UPDATE
         SET quantity = LEAST(${MAX_QTY}, cart_items.quantity + EXCLUDED.quantity), updated_at = now()`,
      [cart.id, input.productId, input.quantity, rows[0].price_paise],
    );
    return loadCart(db, userId);
  });
}

/** Sets a line's quantity (1 to MAX_QTY). Another customer's item looks like "not found". */
export function setQuantity(userId: number, itemId: number, quantity: number) {
  return withTransaction(async (db) => {
    if (!(await lockCart(db, userId))) throw new HttpError(404, 'cart_item_not_found');
    const { rowCount } = await db.query(
      `UPDATE cart_items ci SET quantity = $3, updated_at = now()
         FROM carts ca
        WHERE ci.id = $2 AND ci.cart_id = ca.id AND ca.user_id = $1`,
      [userId, itemId, quantity],
    );
    if (rowCount === 0) throw new HttpError(404, 'cart_item_not_found');
    return loadCart(db, userId);
  });
}

export function removeItem(userId: number, itemId: number) {
  return withTransaction(async (db) => {
    if (!(await lockCart(db, userId))) throw new HttpError(404, 'cart_item_not_found');
    const { rowCount } = await db.query(
      `DELETE FROM cart_items ci USING carts ca
        WHERE ci.id = $2 AND ci.cart_id = ca.id AND ca.user_id = $1`,
      [userId, itemId],
    );
    if (rowCount === 0) throw new HttpError(404, 'cart_item_not_found');
    return loadCart(db, userId);
  });
}

/** Empties the cart. Only the customer's own cart rows are touched. */
export function clearCart(userId: number) {
  return withTransaction(async (db) => {
    const cart = await ensureCart(db, userId);
    await db.query('DELETE FROM cart_items WHERE cart_id = $1', [cart.id]);
    await db.query('UPDATE carts SET store_id = NULL, updated_at = now() WHERE id = $1', [cart.id]);
    return loadCart(db, userId);
  });
}

/**
 * Revalidates the cart against today's stock and prices. With acknowledgePrices,
 * the customer accepts the current prices, so "price changed" stops showing.
 * Stock is never changed by this call.
 */
export function validateCart(userId: number, acknowledgePrices: boolean) {
  return withTransaction(async (db) => {
    const cart = await ensureCart(db, userId);
    if (acknowledgePrices && cart.storeId !== null) {
      await db.query(
        `UPDATE cart_items ci SET price_seen_paise = si.price_paise, updated_at = now()
           FROM store_inventory si
          WHERE ci.cart_id = $1 AND si.store_id = $2 AND si.product_id = ci.product_id`,
        [cart.id, cart.storeId],
      );
    }
    return loadCart(db, userId);
  });
}

/**
 * Merges the guest cart (kept in this browser before login) into the saved cart.
 *  - The same product in both carts is added together, capped at MAX_QTY.
 *  - Products the store no longer sells are not added (reported as skipped).
 *  - If the saved cart already has items from a DIFFERENT store, the saved cart
 *    wins and the guest items are reported as skipped. Nothing is lost silently:
 *    the browser shows the names before it clears its guest cart.
 *  - mergeId makes a retry safe: a repeated merge with the same id changes nothing.
 */
export function mergeGuestCart(
  userId: number,
  input: { mergeId: string; storeId: number; items: { productId: number; quantity: number }[] },
) {
  return withTransaction(async (db) => {
    // Claim the merge id first. A repeat waits for the first attempt and then finds it.
    const claim = await db.query(
      'INSERT INTO cart_merges (user_id, merge_id) VALUES ($1, $2) ON CONFLICT (user_id, merge_id) DO NOTHING',
      [userId, input.mergeId],
    );
    if (claim.rowCount === 0) {
      return { cart: await loadCart(db, userId), skipped: [] as SkippedItem[], replayed: true };
    }

    await assertStoreActive(db, input.storeId);
    const cart = await ensureCart(db, userId);

    // Several lines of the same product in the guest cart become one
    const wanted = new Map<number, number>();
    for (const it of input.items) {
      wanted.set(it.productId, Math.min(MAX_QTY, (wanted.get(it.productId) ?? 0) + it.quantity));
    }
    const { rows: inv } = await db.query(
      `SELECT si.product_id, si.price_paise, si.is_listed, p.name
         FROM store_inventory si JOIN products p ON p.id = si.product_id
        WHERE si.store_id = $1 AND si.product_id = ANY($2::bigint[])`,
      [input.storeId, [...wanted.keys()]],
    );
    const byId = new Map(inv.map((r) => [Number(r.product_id), r]));

    const skipped: SkippedItem[] = [];
    const usable: { productId: number; quantity: number; price: number }[] = [];
    for (const [productId, quantity] of wanted) {
      const r = byId.get(productId);
      if (!r || !r.is_listed) {
        skipped.push({ productId, name: r?.name ?? null, reason: 'not_available' });
      } else {
        usable.push({ productId, quantity, price: r.price_paise });
      }
    }

    const { rows: hasItems } = await db.query('SELECT 1 FROM cart_items WHERE cart_id = $1 LIMIT 1', [cart.id]);
    if (cart.storeId !== null && cart.storeId !== String(input.storeId) && hasItems.length > 0) {
      for (const u of usable) {
        skipped.push({ productId: u.productId, name: byId.get(u.productId)?.name ?? null, reason: 'other_store' });
      }
      return { cart: await loadCart(db, userId), skipped, replayed: false };
    }

    if (cart.storeId !== String(input.storeId)) {
      await db.query('UPDATE carts SET store_id = $2, updated_at = now() WHERE id = $1', [cart.id, input.storeId]);
    }
    for (const u of usable) {
      await db.query(
        `INSERT INTO cart_items (cart_id, product_id, quantity, price_seen_paise)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (cart_id, product_id) DO UPDATE
           SET quantity = LEAST(${MAX_QTY}, cart_items.quantity + EXCLUDED.quantity), updated_at = now()`,
        [cart.id, u.productId, u.quantity, u.price],
      );
    }
    return { cart: await loadCart(db, userId), skipped, replayed: false };
  });
}

/**
 * Called by the order transaction: the lines just ordered leave the cart.
 * Lines the customer added since then are kept.
 */
export async function removeOrderedLines(db: Queryable, userId: number, storeId: number, productIds: number[]) {
  await db.query(
    `DELETE FROM cart_items ci USING carts ca
      WHERE ci.cart_id = ca.id AND ca.user_id = $1 AND ca.store_id = $2
        AND ci.product_id = ANY($3::bigint[])`,
    [userId, storeId, productIds],
  );
}
