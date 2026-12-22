-- 0008 persistent cart: a logged-in customer's cart lives in PostgreSQL, so it
-- survives logout, closing the browser, another device, and days away.
--
-- Rollback (not run automatically; migrations only move forward):
--   DROP TABLE cart_merges, cart_items, carts;

-- One cart per customer. store_id: a cart belongs to ONE store, because stock
-- and prices are per store (store_inventory). NULL = no store chosen yet.
CREATE TABLE IF NOT EXISTS carts (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    BIGINT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  store_id   BIGINT REFERENCES stores(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Lines in a cart. Nothing here reserves stock: stock is only taken when an
-- order is placed (see orders/placeOrder.ts).
CREATE TABLE IF NOT EXISTS cart_items (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  cart_id          BIGINT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  product_id       BIGINT NOT NULL REFERENCES products(id),
  quantity         INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
  -- The price the customer last saw. When the store's price differs, the cart
  -- shows "price changed" until the customer accepts the new price.
  price_seen_paise INTEGER NOT NULL CHECK (price_seen_paise > 0),
  added_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- A product appears at most once per cart. Adding it again adds to the quantity.
  CONSTRAINT uniq_cart_product UNIQUE (cart_id, product_id)
);

-- Guest cart merges already applied. The browser sends a merge id; a repeated
-- request with the same id (a retry after a lost response) changes nothing.
CREATE TABLE IF NOT EXISTS cart_merges (
  user_id    BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  merge_id   UUID   NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, merge_id)
);
