import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { config } from '../src/config/env.js';
import { pool } from '../src/database/pool.js';
import { createDemoAccounts } from '../src/jobs/index.js';
import { createMissingAccounts, PER_STORE } from '../src/services/demo.service.js';
import {
  locateStores, placeTestOrder, registerAdmin, registerAndGetCookie, resetDb, seedShop, sessionCookie,
} from './helpers.js';

const app = buildApp();

async function demo(role: string, storeId = 1, userId?: number) {
  const res = await request(app).post('/api/auth/demo-login').send({ role, storeId, userId });
  expect(res.status).toBe(200);
  return { user: res.body, cookie: sessionCookie(res) };
}

const demoCount = async () =>
  (await pool.query('SELECT count(*)::int AS n FROM users WHERE is_demo')).rows[0].n as number;
const EVERYONE = PER_STORE.customer + PER_STORE.admin + PER_STORE.rider;

beforeEach(async () => {
  config.DEMO_LOGIN = true;
  await resetDb();
  await seedShop(); // stores 1 (Central) and 2 (North)
  await locateStores();
});
afterEach(() => {
  config.DEMO_LOGIN = false;
});

describe('demo accounts', () => {
  it('gives every store its own customers, admins and riders, once', async () => {
    expect(await createDemoAccounts.run()).toBe(`added ${2 * EVERYONE} demo accounts`);
    const { rows } = await pool.query(
      `SELECT store_id::int, role, count(*)::int AS n FROM users WHERE is_demo GROUP BY 1, 2 ORDER BY 1, 2`,
    );
    expect(rows).toEqual([1, 2].flatMap((store_id) => [
      { store_id, role: 'admin', n: PER_STORE.admin },
      { store_id, role: 'customer', n: PER_STORE.customer },
      { store_id, role: 'rider', n: PER_STORE.rider },
    ]));
    expect(await createDemoAccounts.run()).toBeUndefined(); // full: nothing to add
  });

  it('two instances topping up at once do not double the accounts', async () => {
    await Promise.all([createMissingAccounts(), createMissingAccounts(), createMissingAccounts(1)]);
    expect(await demoCount()).toBe(2 * EVERYONE);
  });

  it('a store opened later, or one that lost a rider, is topped up', async () => {
    await createMissingAccounts();
    await pool.query(`INSERT INTO stores (name, city, pincode) VALUES ('New', 'Mohali', '160062')`);
    await pool.query(`UPDATE users SET role = 'customer', store_id = NULL
                       WHERE id = (SELECT id FROM users WHERE role = 'rider' AND store_id = 1 LIMIT 1)`);
    expect(await createMissingAccounts()).toBe(EVERYONE + 1);
  });

  it('every demo customer has a default address their store delivers to', async () => {
    await createMissingAccounts();
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n, bool_and(a.is_default AND km_between(a.lat, a.lng, s.lat, s.lng) < s.radius_km) AS ok
         FROM users u JOIN stores s ON s.id = u.store_id JOIN addresses a ON a.user_id = u.id
        WHERE u.is_demo AND u.role = 'customer'`,
    );
    expect(rows[0]).toEqual({ n: 2 * PER_STORE.customer, ok: true });
  });

  it('does nothing when demo mode is off', async () => {
    config.DEMO_LOGIN = false;
    expect(await createDemoAccounts.run()).toBeUndefined();
    expect(await demoCount()).toBe(0);
  });
});

describe('instant login', () => {
  it.each(['customer', 'admin', 'rider'])('logs in as a %s of the chosen store, creating people if needed', async (role) => {
    const { user, cookie } = await demo(role, 2);
    expect(user).toMatchObject({ role, store_id: '2', email_verified: true, must_verify_email: false });
    expect(user).not.toHaveProperty('password_hash');
    expect(user).not.toHaveProperty('token_version');
    const me = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(me.body.id).toBe(user.id);
  });

  it('gives the same person back when asked, but never a real or another role’s account', async () => {
    const first = await demo('customer');
    for (let i = 0; i < 5; i++) expect((await demo('customer', 1, Number(first.user.id))).user.id).toBe(first.user.id);

    const boss = await registerAdmin(app);
    const { body: real } = await request(app).get('/api/auth/me').set('Cookie', boss);
    const asked = await demo('admin', 1, Number(real.id));
    expect(asked.user.id).not.toBe(real.id);
    expect(asked.user.store_id).toBe('1');
    expect((await demo('customer', 1, Number(asked.user.id))).user.role).toBe('customer');
  });

  it('works without a store, and refuses bad input', async () => {
    const res = await request(app).post('/api/auth/demo-login').send({ role: 'rider' });
    expect(res.body.store_id).toBe('1'); // first by name: Central
    expect((await request(app).post('/api/auth/demo-login').send({ role: 'owner' })).status).toBe(400);
    expect((await request(app).post('/api/auth/demo-login').send({ role: 'rider', storeId: 99 })).status).toBe(404);
  });

  it('switched off: no buttons, no login, and open demo sessions end; real ones do not', async () => {
    const { cookie } = await demo('admin');
    const real = await registerAndGetCookie(app);
    expect((await request(app).get('/api/auth/demo')).body).toEqual({ enabled: true });
    config.DEMO_LOGIN = false;
    expect((await request(app).get('/api/auth/demo')).body).toEqual({ enabled: false });
    expect((await request(app).post('/api/auth/demo-login').send({ role: 'admin' })).status).toBe(404);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
    expect((await request(app).get('/api/auth/me').set('Cookie', real)).status).toBe(200);
  });

  it('counts towards the login rate limit', async () => {
    const limited = buildApp({ rateLimits: { authPer15Min: 2, checkoutPerMin: 100, apiPerMin: 100 } });
    const go = () => request(limited).post('/api/auth/demo-login').send({ role: 'customer', storeId: 1 });
    expect([(await go()).status, (await go()).status, (await go()).status]).toEqual([200, 200, 429]);
  });
});

describe('a whole order with the three demo logins', () => {
  it('customer orders, the store admin packs, the store rider delivers', async () => {
    const customer = await demo('customer');
    const addressId = Number((await request(app).get('/api/me/addresses').set('Cookie', customer.cookie)).body[0].id);
    const order = await request(app).post('/api/orders').set('Cookie', customer.cookie).set('Idempotency-Key', 'demo-1')
      .send({ storeId: 1, slotId: 1, addressId, items: [{ productId: 1, quantity: 1 }] });
    expect(order.status).toBe(201);
    const id = order.body.orderId;

    const admin = await demo('admin');
    expect((await request(app).get('/api/admin/orders').set('Cookie', admin.cookie)).body.map((o: any) => o.id)).toEqual([id]);
    expect((await request(app).patch(`/api/admin/orders/${id}/status`).set('Cookie', admin.cookie).send({ status: 'PACKED' })).status).toBe(200);

    const rider = await demo('rider');
    expect((await request(app).post(`/api/rider/orders/${id}/pickup`).set('Cookie', rider.cookie)).status).toBe(200);
    expect((await request(app).post(`/api/rider/orders/${id}/deliver`).set('Cookie', rider.cookie)).status).toBe(200);

    const seen = await request(app).get(`/api/orders/${id}`).set('Cookie', customer.cookie);
    expect(seen.body).toMatchObject({ status: 'DELIVERED', rider_name: rider.user.name });
  });
});

describe('a store admin manages only their own store', () => {
  let north: string; // admin of store 2
  let orderId: string; // an order at store 1
  const get = (path: string) => request(app).get(`/api/admin${path}`).set('Cookie', north);

  beforeEach(async () => {
    north = (await demo('admin', 2)).cookie;
    orderId = await placeTestOrder(app, await registerAndGetCookie(app), [{ productId: 2, quantity: 1 }]);
    await createMissingAccounts();
  });

  it("can't see or change another store's orders", async () => {
    expect((await get('/orders')).body).toEqual([]);
    expect((await get('/orders?storeId=1')).status).toBe(403);
    expect((await get(`/orders/${orderId}`)).status).toBe(404);
    for (const status of ['PACKED', 'CANCELLED']) {
      expect((await request(app).patch(`/api/admin/orders/${orderId}/status`).set('Cookie', north).send({ status })).status).toBe(404);
    }
    const { rows } = await pool.query('SELECT status FROM orders WHERE id = $1', [orderId]);
    expect(rows[0].status).toBe('PLACED');
  });

  it("can't touch another store's stock or slots, only their own", async () => {
    expect((await get('/stores/1/inventory')).status).toBe(403);
    expect((await get('/stores/2/inventory')).status).toBe(200);
    const patch = await request(app).patch('/api/admin/stores/1/inventory/1').set('Cookie', north).send({ adjustStockBy: 5 });
    expect(patch.status).toBe(403);
    const slot = (store: number) => request(app).post(`/api/admin/stores/${store}/slots`).set('Cookie', north)
      .send({ startsAt: new Date(Date.now() + 86_400_000), capacity: 5 });
    expect((await slot(1)).status).toBe(403);
    expect((await slot(2)).status).toBe(201);
  });

  it('sees only their store in stores, riders and reports', async () => {
    expect((await get('/stores')).body.map((s: any) => s.name)).toEqual(['North']);
    const riders = (await get('/riders')).body;
    expect(riders).toHaveLength(PER_STORE.rider);
    expect(new Set(riders.map((r: any) => r.store_name))).toEqual(new Set(['North']));
    expect((await get('/reports/sales')).body).toEqual([]);
    expect((await get('/reports/top-products?storeId=1')).status).toBe(403);
    expect((await get('/reports/slots?storeId=1')).status).toBe(403);
  });

  it("can't manage another store's riders", async () => {
    const { rows } = await pool.query(`SELECT id FROM users WHERE role = 'rider' AND store_id = 1 LIMIT 1`);
    expect((await request(app).delete(`/api/admin/riders/${rows[0].id}`).set('Cookie', north)).status).toBe(404);
    const add = await request(app).post('/api/admin/riders').set('Cookie', north).send({ email: 'asha@example.com', storeId: 1 });
    expect(add.status).toBe(403);
  });

  it("can't open or close stores, or change photos shared by all stores", async () => {
    const as = (r: request.Test) => r.set('Cookie', north);
    expect((await as(request(app).post('/api/admin/stores')).send({ name: 'Mine', pincode: '160017' })).body.error).toBe('head_office_only');
    expect((await as(request(app).patch('/api/admin/stores/2')).send({ isActive: false })).status).toBe(403);
    expect((await as(request(app).delete('/api/admin/products/1/image'))).status).toBe(403);
  });

  it('head office (no store) still manages every store', async () => {
    const boss = await registerAdmin(app);
    const as = (path: string) => request(app).get(`/api/admin${path}`).set('Cookie', boss);
    expect((await as('/orders')).body).toHaveLength(1);
    expect((await as('/stores')).body).toHaveLength(2);
    expect((await as('/riders')).body).toHaveLength(2 * PER_STORE.rider);
    expect((await as('/stores/1/inventory')).status).toBe(200);
    expect((await as('/reports/sales')).body).toHaveLength(1);
  });
});
