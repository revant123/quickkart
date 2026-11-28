import { describe, expect, it } from 'vitest';
import { DETOUR_TOLERANCE_MIN, kmBetween, planInsertion, travelMin } from '../src/modules/rider/batching.js';

// Store 1 and a few drop-offs, in degrees (about 0.44 km north, 0.29 km east, 17 km north)
const STORE = { lat: 30.741, lng: 76.782 };
const NORTH = { lat: 30.745, lng: 76.782 };
const EAST = { lat: 30.741, lng: 76.785 };
const FAR = { lat: 30.9, lng: 76.782 };

describe('distance and time', () => {
  it('matches the SQL km_between() formula (about 0.44 km for 0.004 degrees of latitude)', () => {
    expect(kmBetween(STORE, NORTH)).toBeCloseTo(0.445, 2);
  });

  it('estimates riding time from road distance and average speed', () => {
    // 1 km straight line -> 1.3 km by road -> 1.3 / 20 h -> 3.9 minutes
    const oneKmNorth = { lat: STORE.lat + 1 / 111.2, lng: STORE.lng };
    expect(travelMin(STORE, oneKmNorth)).toBeCloseTo(3.9, 1);
  });
});

describe('planInsertion (can this order join the bike?)', () => {
  it('an empty bike always takes the order: it starts a new trip', () => {
    expect(planInsertion(STORE, [], FAR)).toEqual({ ok: true, position: 0, detourMin: 0 });
  });

  it('accepts a drop-off that is on the way, within the tolerance', () => {
    const plan = planInsertion(STORE, [NORTH], EAST);
    expect(plan.ok).toBe(true);
    if (plan.ok) {
      expect(plan.detourMin).toBeLessThanOrEqual(DETOUR_TOLERANCE_MIN);
      // East is closer to the store than north, so it becomes the first drop
      expect(plan.position).toBe(0);
    }
  });

  it('refuses a drop-off that adds more than the tolerance, and says how much it would add', () => {
    const plan = planInsertion(STORE, [NORTH], FAR);
    expect(plan).toMatchObject({ ok: false, reason: 'not_on_the_way' });
    if (!plan.ok) expect(plan.detourMin!).toBeGreaterThan(DETOUR_TOLERANCE_MIN);
  });

  it('puts a drop-off further along the same road after the stop it passes', () => {
    const beyondNorth = { lat: 30.748, lng: 76.782 };
    const plan = planInsertion(STORE, [NORTH], beyondNorth);
    expect(plan.ok && plan.position).toBe(1);
  });

  it('refuses a fourth order: a bike carries at most three', () => {
    const near = { lat: 30.7425, lng: 76.7815 };
    expect(planInsertion(STORE, [NORTH, EAST, near], EAST)).toEqual({ ok: false, reason: 'trip_full' });
  });

  it('refuses to batch when a coordinate is missing (cannot tell if it is on the way)', () => {
    expect(planInsertion(STORE, [NORTH], null)).toMatchObject({ ok: false, reason: 'not_on_the_way' });
    expect(planInsertion(null, [NORTH], EAST)).toMatchObject({ ok: false, reason: 'not_on_the_way' });
  });
});
