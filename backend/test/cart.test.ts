import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/database/pool.js';
import {
  resetDb, registerAndGetCookie, seedShop, addAddress, sessionCookie,
} from './helpers.js';

const app = buildApp();
let cookie: string;

afterAll(() => pool.end());

const get = () => request(app).get('/api/cart').set('Cookie', cookie);
const addTo = (productId: number, quantity?: number, storeId = 1, c = cookie) =>
  request(app).post('/api/cart/items').set('Cookie', c).send({ storeId, productId, quantity });
const itemIdOf = (cart: { items: { itemId: number; productId: number }[] }, productId: number) =>
  cart.items.find((i) => i.productId === productId)!.itemId;

/** Pushes every cart timestamp back by `days` days, to simulate time passing. */
async function ageCartBy(days: number) {
  await pool.query(`UPDATE carts SET updated_at = now() - make_interval(days => $1)`, [days]);
  await pool.query(`UPDATE cart_items SET added_at = now() - make_interval(days => $1)`, [days]);
}

describe('persistent cart: basics', () => {
  beforeEach(async () => {
    await resetDb();
    await seedShop({ stock1: 50, stock2: 50 });
    cookie = await registerAndGetCookie(app);
  });

  it('requires a logged-in customer', async () => {
    const res = await request(app).get('/api/cart');
    expect(res.status).toBe(401);
    const add = await request(app).post('/api/cart/items').send({ storeId: 1, productId: 1 });
    expect(add.status).toBe(401);
  });

  it('starts empty', async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
    expect(res.body.summary.canCheckout).toBe(false);
  });

  it('adds a product and saves it in PostgreSQL', async () => {
    const res = await addTo(1, 2);
    expect(res.status).toBe(200);
    expect(res.body.storeId).toBe(1);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ productId: 1, quantity: 2, pricePaise: 5000, status: 'ok' });
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM cart_items');
    expect(rows[0].n).toBe(1);
  });

  it('adding the same product again adds to its quantity (no duplicate line)', async () => {
    await addTo(1, 2);
    const res = await addTo(1, 3);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].quantity).toBe(5);
  });

  it('caps one product at 20 units', async () => {
    await addTo(1, 15);
    const res = await addTo(1, 15);
    expect(res.body.items[0].quantity).toBe(20);
  });

  it('increases and decreases quantity, and the change persists', async () => {
    const cart = (await addTo(1, 1)).body;
    const up = await request(app).patch(`/api/cart/items/${itemIdOf(cart, 1)}`).set('Cookie', cookie).send({ quantity: 4 });
    expect(up.body.items[0].quantity).toBe(4);
    const down = await request(app).patch(`/api/cart/items/${itemIdOf(cart, 1)}`).set('Cookie', cookie).send({ quantity: 2 });
    expect((await get()).body.items[0].quantity).toBe(2);
    expect(down.status).toBe(200);
  });

  it('removes one product and clears the whole cart, both persisted', async () => {
    const cart = (await addTo(1, 1)).body;
    await addTo(2, 1);
    const removed = await request(app).delete(`/api/cart/items/${itemIdOf(cart, 1)}`).set('Cookie', cookie);
    expect(removed.body.items.map((i: { productId: number }) => i.productId)).toEqual([2]);
    const cleared = await request(app).delete('/api/cart').set('Cookie', cookie);
    expect(cleared.body.items).toEqual([]);
    expect((await get()).body.items).toEqual([]);
  });

  it('rejects bad input: zero, too many, and non-integer quantities', async () => {
    const cart = (await addTo(1, 1)).body;
    const id = itemIdOf(cart, 1);
    for (const quantity of [0, 21, 1.5]) {
      const res = await request(app).patch(`/api/cart/items/${id}`).set('Cookie', cookie).send({ quantity });
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('validation_failed');
    }
    const bad = await request(app).post('/api/cart/items').set('Cookie', cookie).send({ storeId: -1, productId: 1 });
    expect(bad.status).toBe(400);
  });

  it('refuses to add a product the store does not sell, or that is sold out', async () => {
    const notSold = await addTo(99);
    expect(notSold.status).toBe(409);
    await pool.query('UPDATE store_inventory SET stock = 0 WHERE product_id = 1');
    const soldOut = await addTo(1);
    expect(soldOut.status).toBe(409);
    expect(soldOut.body.error).toBe('out_of_stock');
  });

  it('adding from another store starts the cart again from that store', async () => {
    await pool.query(`INSERT INTO store_inventory (store_id, product_id, price_paise, stock) VALUES (2, 2, 2500, 10)`);
    await addTo(1, 2, 1);
    await addTo(1, 1, 1);
    const res = await addTo(2, 1, 2);
    expect(res.body.storeId).toBe(2);
    expect(res.body.items).toEqual([expect.objectContaining({ productId: 2, quantity: 1, pricePaise: 2500 })]);
  });
});

describe('persistent cart: survives everything the customer does', () => {
  beforeEach(async () => {
    await resetDb();
    await seedShop({ stock1: 50, stock2: 50 });
    cookie = await registerAndGetCookie(app);
  });

  it('survives logout and login again', async () => {
    await addTo(1, 2);
    await request(app).post('/api/auth/logout').set('Cookie', cookie);
    // Logging out must never delete the saved cart
    const login = await request(app).post('/api/auth/login').send({ email: 'asha@example.com', password: 'correct-horse-1' });
    const again = sessionCookie(login);
    const res = await request(app).get('/api/cart').set('Cookie', again);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].quantity).toBe(2);
  });

  it('is available on another device after logging in there', async () => {
    await addTo(1, 3);
    const login = await request(app).post('/api/auth/login').send({ email: 'asha@example.com', password: 'correct-horse-1' });
    const phone = sessionCookie(login);
    const res = await request(app).get('/api/cart').set('Cookie', phone);
    expect(res.body.items[0]).toMatchObject({ productId: 1, quantity: 3 });
  });

  it('is still there after two days, and after three weeks', async () => {
    await addTo(1, 2);
    await addTo(2, 1);
    await ageCartBy(2);
    expect((await get()).body.items).toHaveLength(2);
    await ageCartBy(21);
    expect((await get()).body.items).toHaveLength(2);
  });

  it('a customer cannot see or change another customer\'s cart', async () => {
    const cart = (await addTo(1, 2)).body;
    const other = await registerAndGetCookie(app, 'ravi@example.com');
    expect((await request(app).get('/api/cart').set('Cookie', other)).body.items).toEqual([]);
    const patch = await request(app).patch(`/api/cart/items/${itemIdOf(cart, 1)}`).set('Cookie', other).send({ quantity: 9 });
    expect(patch.status).toBe(404);
    const del = await request(app).delete(`/api/cart/items/${itemIdOf(cart, 1)}`).set('Cookie', other);
    expect(del.status).toBe(404);
    expect((await get()).body.items[0].quantity).toBe(2);
  });

  it('concurrent adds of the same product make ONE line, with every unit counted', async () => {
    await Promise.all(Array.from({ length: 10 }, () => addTo(1, 1)));
    const res = await get();
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].quantity).toBe(10);
  });
});

describe('persistent cart: stock and price revalidation', () => {
  beforeEach(async () => {
    await resetDb();
    await seedShop({ stock1: 50, stock2: 50 });
    cookie = await registerAndGetCookie(app);
  });

  it('a product that goes out of stock stays in the cart, flagged, and blocks checkout', async () => {
    await addTo(1, 2);
    await addTo(2, 1);
    await pool.query('UPDATE store_inventory SET stock = 0 WHERE product_id = 1');
    const res = await get();
    expect(res.body.items.map((i: { productId: number }) => i.productId)).toEqual([1, 2]);
    expect(res.body.items[0].status).toBe('out_of_stock');
    expect(res.body.summary.canCheckout).toBe(false);
    // The subtotal counts only what can still be bought
    expect(res.body.summary.subtotalPaise).toBe(2000);
  });

  it('when stock drops below the requested quantity, it reports what is left', async () => {
    await addTo(1, 5);
    await pool.query('UPDATE store_inventory SET stock = 2 WHERE product_id = 1');
    const res = await get();
    expect(res.body.items[0]).toMatchObject({ status: 'limited', availableQty: 2, quantity: 5 });
    expect(res.body.summary.canCheckout).toBe(false);
    // Reducing the quantity to what is available makes it orderable again
    const cart = res.body;
    await request(app).patch(`/api/cart/items/${itemIdOf(cart, 1)}`).set('Cookie', cookie).send({ quantity: 2 });
    expect((await get()).body.summary.canCheckout).toBe(true);
  });

  it('a price change shows the new price and the change, and is cleared when accepted', async () => {
    await addTo(1, 2);
    await pool.query('UPDATE store_inventory SET price_paise = 6000 WHERE product_id = 1');
    let item = (await get()).body.items[0];
    expect(item).toMatchObject({ pricePaise: 6000, pricePaiseSeen: 5000, priceChanged: true, lineTotalPaise: 12000 });
    const accepted = await request(app).post('/api/cart/validate').set('Cookie', cookie).send({ acknowledgePrices: true });
    item = accepted.body.items[0];
    expect(item.priceChanged).toBe(false);
    expect(item.pricePaiseSeen).toBe(6000);
  });

  it('plain revalidation does not hide a price change', async () => {
    await addTo(1, 1);
    await pool.query('UPDATE store_inventory SET price_paise = 4000 WHERE product_id = 1');
    const res = await request(app).post('/api/cart/validate').set('Cookie', cookie).send({});
    expect(res.body.items[0].priceChanged).toBe(true);
  });

  it('a product the store stopped selling is marked unavailable, not silently removed', async () => {
    await addTo(1, 1);
    await pool.query('UPDATE store_inventory SET is_listed = false WHERE product_id = 1');
    const res = await get();
    expect(res.body.items[0].status).toBe('unavailable');
    expect(res.body.summary.canCheckout).toBe(false);
  });

  it('checkout cannot charge a stale price: the order uses the price in the database', async () => {
    const address = await addAddress(app, cookie);
    await addTo(1, 1);
    await pool.query('UPDATE store_inventory SET price_paise = 7000 WHERE product_id = 1');
    const res = await request(app)
      .post('/api/orders')
      .set('Cookie', cookie)
      .set('Idempotency-Key', randomUUID())
      // The client claims the old price; the server ignores it
      .send({ storeId: 1, slotId: 1, addressId: address, items: [{ productId: 1, quantity: 1, pricePaise: 5000 }] });
    expect(res.status).toBe(201);
    expect(res.body.totalPaise).toBe(7000);
  });

  it('placing an order removes the ordered lines from the cart and keeps the rest', async () => {
    const address = await addAddress(app, cookie);
    await addTo(1, 1);
    await addTo(2, 1);
    await request(app)
      .post('/api/orders')
      .set('Cookie', cookie)
      .set('Idempotency-Key', randomUUID())
      .send({ storeId: 1, slotId: 1, addressId: address, items: [{ productId: 1, quantity: 1 }] });
    const left = (await get()).body.items;
    expect(left.map((i: { productId: number }) => i.productId)).toEqual([2]);
  });
});

describe('persistent cart: merging the guest cart at login', () => {
  beforeEach(async () => {
    await resetDb();
    await seedShop({ stock1: 50, stock2: 50 });
    cookie = await registerAndGetCookie(app);
  });

  const merge = (body: object, c = cookie) => request(app).post('/api/cart/merge').set('Cookie', c).send(body);

  it('adds guest items to the saved cart and combines the quantities of a shared product', async () => {
    await addTo(1, 2);
    const res = await merge({
      mergeId: randomUUID(),
      storeId: 1,
      items: [{ productId: 1, quantity: 3 }, { productId: 2, quantity: 1 }],
    });
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.cart.items.map((i: { productId: number; quantity: number }) => [i.productId, i.quantity]));
    expect(byId).toEqual({ 1: 5, 2: 1 });
    expect(res.body.skipped).toEqual([]);
  });

  it('a retried merge with the same id does not add the quantities twice', async () => {
    const mergeId = randomUUID();
    const body = { mergeId, storeId: 1, items: [{ productId: 1, quantity: 3 }] };
    await merge(body);
    const retry = await merge(body);
    expect(retry.body.replayed).toBe(true);
    expect(retry.body.cart.items[0].quantity).toBe(3);
  });

  it('keeps the saved cart when it is from another store, and reports the guest items as skipped', async () => {
    await pool.query(`INSERT INTO store_inventory (store_id, product_id, price_paise, stock) VALUES (2, 2, 2500, 10)`);
    await addTo(1, 1, 1);
    const res = await merge({ mergeId: randomUUID(), storeId: 2, items: [{ productId: 2, quantity: 1 }] });
    expect(res.body.cart.storeId).toBe(1);
    expect(res.body.skipped).toEqual([expect.objectContaining({ productId: 2, reason: 'other_store' })]);
    expect(res.body.cart.items.map((i: { productId: number }) => i.productId)).toEqual([1]);
  });

  it('skips guest products the store no longer sells', async () => {
    await pool.query('UPDATE store_inventory SET is_listed = false WHERE product_id = 2');
    const res = await merge({ mergeId: randomUUID(), storeId: 1, items: [{ productId: 2, quantity: 1 }] });
    expect(res.body.skipped).toEqual([expect.objectContaining({ productId: 2, reason: 'not_available' })]);
    expect(res.body.cart.items).toEqual([]);
  });

  it('caps the merged quantity at 20', async () => {
    await addTo(1, 15);
    const res = await merge({ mergeId: randomUUID(), storeId: 1, items: [{ productId: 1, quantity: 15 }] });
    expect(res.body.cart.items[0].quantity).toBe(20);
  });

  it('rejects a merge without a valid id', async () => {
    const res = await merge({ mergeId: 'not-a-uuid', storeId: 1, items: [] });
    expect(res.status).toBe(400);
  });
});
