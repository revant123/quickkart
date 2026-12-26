import { beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';
import { pool } from '../src/database/pool.js';
import {
  locateStores, placeTestOrder, registerAdmin, registerAndGetCookie, resetDb, seedShop,
} from './helpers.js';

// Trips: a rider carries up to 3 orders whose drop-offs are on the way to each other.
// Store 1 sits at (30.7410, 76.7820). The spots below are all within the detour
// tolerance of each other, except FAR (about 17 km north).

const app = buildApp();
let admin: string;
let customer: string;

const NEAR_N = { lat: 30.7450, lng: 76.7820 };
const NEAR_E = { lat: 30.7410, lng: 76.7850 };
const NEAR_NE = { lat: 30.7440, lng: 76.7850 };
const NEAR_W = { lat: 30.7430, lng: 76.7800 };
const FAR = { lat: 30.9000, lng: 76.7820 };

async function makeRider(email: string) {
  const cookie = await registerAndGetCookie(app, email);
  await request(app).post('/api/admin/riders').set('Cookie', admin).send({ email, storeId: 1 }).expect(200);
  return cookie;
}

/** A packed order whose delivery point is `spot`. Returns the order id. */
async function packedAt(spot: { lat: number; lng: number }) {
  const id = await placeTestOrder(app, customer, [{ productId: 1, quantity: 1 }]);
  await pool.query('UPDATE orders SET delivery_lat = $2, delivery_lng = $3 WHERE id = $1', [id, spot.lat, spot.lng]);
  await request(app).patch(`/api/admin/orders/${id}/status`).set('Cookie', admin).send({ status: 'PACKED' }).expect(200);
  return id;
}

const pickup = (rider: string, id: string) => request(app).post(`/api/rider/orders/${id}/pickup`).set('Cookie', rider);
const deliver = (rider: string, id: string) => request(app).post(`/api/rider/orders/${id}/deliver`).set('Cookie', rider);

/** Order ids on the rider's bike, in drop-off order. */
async function onBike(rider: string): Promise<string[]> {
  const res = await request(app).get('/api/rider/orders').set('Cookie', rider);
  return res.body.mine.map((o: any) => o.id);
}

beforeEach(async () => {
  await resetDb();
  await seedShop({ stock1: 50 });
  await locateStores();
  admin = await registerAdmin(app);
  customer = await registerAndGetCookie(app, 'asha@example.com');
});

describe('batching: several orders on one trip', () => {
  it('an order on the way joins the trip; drop-offs are kept in route order', async () => {
    const rider = await makeRider('ravi@example.com');
    const north = await packedAt(NEAR_N);
    const east = await packedAt(NEAR_E);

    expect((await pickup(rider, north)).status).toBe(200);
    const second = await pickup(rider, east);
    expect(second.status).toBe(200);
    expect(second.body.stop).toBe(1); // east is nearer the store, so it is the first drop

    expect(await onBike(rider)).toEqual([east, north]);
    const { rows } = await pool.query('SELECT count(DISTINCT trip_id)::int AS trips FROM orders WHERE rider_id = (SELECT id FROM users WHERE email = $1)', ['ravi@example.com']);
    expect(rows[0].trips).toBe(1);
  });

  it('an order far off the route is refused (409 not_on_the_way) and stays packed for another rider', async () => {
    const ravi = await makeRider('ravi@example.com');
    const neha = await makeRider('neha@example.com');
    const north = await packedAt(NEAR_N);
    const far = await packedAt(FAR);
    await pickup(ravi, north).then((r) => expect(r.status).toBe(200));

    const refused = await pickup(ravi, far);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('not_on_the_way');
    expect(refused.body.details.detour_min).toBeGreaterThan(5);
    expect(refused.body.details.limit_min).toBe(5);

    const { rows } = await pool.query('SELECT status, rider_id FROM orders WHERE id = $1', [far]);
    expect(rows[0]).toEqual({ status: 'PACKED', rider_id: null });
    expect((await pickup(neha, far)).status).toBe(200); // a rider with an empty bike takes it
  });

  it('a bike carries at most three orders: the fourth is refused (409 trip_full)', async () => {
    const rider = await makeRider('ravi@example.com');
    const ids = [await packedAt(NEAR_N), await packedAt(NEAR_E), await packedAt(NEAR_NE), await packedAt(NEAR_W)];
    for (const id of ids.slice(0, 3)) expect((await pickup(rider, id)).status).toBe(200);

    const fourth = await pickup(rider, ids[3]);
    expect(fourth.status).toBe(409);
    expect(fourth.body.error).toBe('trip_full');
    expect(await onBike(rider)).toHaveLength(3);
  });

  it('one rider tapping four nearby orders at once still ends with exactly three on the bike', async () => {
    const rider = await makeRider('ravi@example.com');
    const ids = [await packedAt(NEAR_N), await packedAt(NEAR_E), await packedAt(NEAR_NE), await packedAt(NEAR_W)];
    const results = await Promise.all(ids.map((id) => pickup(rider, id)));

    expect(results.filter((r) => r.status === 200)).toHaveLength(3);
    expect(results.filter((r) => r.body.error === 'trip_full')).toHaveLength(1);
    expect(await onBike(rider)).toHaveLength(3);
    const { rows } = await pool.query(
      `SELECT count(*)::int AS n, count(DISTINCT trip_id)::int AS trips, array_agg(stop_seq ORDER BY stop_seq) AS seqs
         FROM orders WHERE status = 'OUT_FOR_DELIVERY'`,
    );
    expect(rows[0]).toMatchObject({ n: 3, trips: 1, seqs: [1, 2, 3] });
  });

  it('two different riders can each take an order near the same store at the same time', async () => {
    const ravi = await makeRider('ravi@example.com');
    const neha = await makeRider('neha@example.com');
    const a = await packedAt(NEAR_N);
    const b = await packedAt(NEAR_E);
    const [r1, r2] = await Promise.all([pickup(ravi, a), pickup(neha, b)]);
    expect([r1.status, r2.status]).toEqual([200, 200]);
    expect(await onBike(ravi)).toEqual([a]);
    expect(await onBike(neha)).toEqual([b]);
  });
});

describe('batching: the trip ends when the bike is empty', () => {
  it('delivering the last order closes the trip; the next pickup starts a new one', async () => {
    const rider = await makeRider('ravi@example.com');
    const first = await packedAt(NEAR_N);
    await pickup(rider, first);
    expect((await deliver(rider, first)).status).toBe(200);

    const open = await pool.query('SELECT count(*)::int AS n FROM delivery_trips WHERE ended_at IS NULL');
    expect(open.rows[0].n).toBe(0);

    const later = await packedAt(FAR); // far away, but the bike is empty again
    expect((await pickup(rider, later)).status).toBe(200);
    const trips = await pool.query('SELECT count(*)::int AS n FROM delivery_trips');
    expect(trips.rows[0].n).toBe(2);
  });

  it('while one order is still on the bike, the trip stays open', async () => {
    const rider = await makeRider('ravi@example.com');
    const a = await packedAt(NEAR_N);
    const b = await packedAt(NEAR_E);
    await pickup(rider, a);
    await pickup(rider, b);
    await deliver(rider, a);
    const open = await pool.query('SELECT count(*)::int AS n FROM delivery_trips WHERE ended_at IS NULL');
    expect(open.rows[0].n).toBe(1);
  });
});

describe('batching: the rider app sees what fits', () => {
  it('ready orders say whether they would join the bike', async () => {
    const rider = await makeRider('ravi@example.com');
    const north = await packedAt(NEAR_N);
    const far = await packedAt(FAR);
    const east = await packedAt(NEAR_E);
    await pickup(rider, north);

    const res = await request(app).get('/api/rider/orders').set('Cookie', rider);
    expect(res.body.limits).toEqual({ max_orders: 3, detour_min: 5 });
    const byId = Object.fromEntries(res.body.ready.map((o: any) => [o.id, o.join]));
    expect(byId[east]).toMatchObject({ ok: true });
    expect(byId[far]).toMatchObject({ ok: false, reason: 'not_on_the_way' });
    expect(res.body.ready.map((o: any) => o.id)).not.toContain(north);
  });
});
