// ---------------------------------------------------------------------------
// Batching: can a rider take one more order on the bike?
//
// Riders often carry 2-3 orders per trip. An order is added only if it is
// "on the way": the extra travel it causes stays within a small tolerance.
//
// The method is cheapest insertion (Solomon, 1987; see Toth & Vigo, "Vehicle
// Routing", 2nd ed., 2014, ch. 4): try the new drop-off between every pair of
// stops on the current route (and at the start and end), and keep the position
// that adds the least travel. Existing stops keep their order.
//
// Times come from straight-line distance x ROAD_FACTOR at AVG_SPEED_KMH. That is
// a rough estimate, good enough to compare two options. It is not a road router.
// ---------------------------------------------------------------------------

/** Most orders one rider carries at once. */
export const TRIP_MAX_ORDERS = 3;
/** Most extra travel (minutes) an order may add to a trip. */
export const DETOUR_TOLERANCE_MIN = 5;
/** Road distance is longer than the straight line; this factor estimates it. */
export const ROAD_FACTOR = 1.3;
/** Average speed of a rider's bike in town traffic. */
export const AVG_SPEED_KMH = 20;

export type Point = { lat: number; lng: number };

export type JoinResult =
  | { ok: true; position: number; detourMin: number }
  | { ok: false; reason: 'trip_full' | 'not_on_the_way'; detourMin?: number };

/** Great-circle distance in km (same formula as the km_between() SQL function). */
export function kmBetween(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/** Estimated riding time in minutes between two points. */
export function travelMin(a: Point, b: Point): number {
  return ((kmBetween(a, b) * ROAD_FACTOR) / AVG_SPEED_KMH) * 60;
}

/**
 * Where a new drop-off fits on the route, and how much extra travel it adds.
 *
 * `stops` are the drop-offs already on the bike, in route order. The route runs
 * store -> stops[0] -> ... -> stops[n-1]. `position` is the index in `stops` where
 * the new order goes (0 = first drop, stops.length = last drop).
 */
export function planInsertion(store: Point | null, stops: (Point | null)[], candidate: Point | null): JoinResult {
  if (stops.length >= TRIP_MAX_ORDERS) return { ok: false, reason: 'trip_full' };
  // An empty bike can always take an order: that starts a new trip
  if (stops.length === 0) return { ok: true, position: 0, detourMin: 0 };
  // Without coordinates we cannot tell whether it is on the way
  if (!store || !candidate || stops.some((s) => s === null)) return { ok: false, reason: 'not_on_the_way' };

  const route = [store, ...(stops as Point[])]; // index 0 is the store
  let best = { position: 0, added: Infinity };
  for (let i = 0; i < route.length; i++) {
    const prev = route[i];
    const next = route[i + 1]; // undefined after the last stop
    const added = next
      ? travelMin(prev, candidate) + travelMin(candidate, next) - travelMin(prev, next)
      : travelMin(prev, candidate);
    if (added < best.added) best = { position: i, added };
  }
  const detourMin = Math.max(0, Math.round(best.added * 10) / 10);
  if (detourMin > DETOUR_TOLERANCE_MIN) return { ok: false, reason: 'not_on_the_way', detourMin };
  return { ok: true, position: best.position, detourMin };
}
