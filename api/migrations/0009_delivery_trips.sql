-- 0009 delivery trips: one bike run for one rider, carrying up to three orders
-- that are on the way to each other (Zepto-style batching).
--
-- A trip starts when a rider with nothing on their bike picks up an order. Later
-- pickups join the same trip only if the detour is small (see
-- src/modules/rider/batching.ts). stop_seq is the drop-off order on the route.
--
-- Rollback (only if no code uses these):
--   ALTER TABLE orders DROP COLUMN IF EXISTS stop_seq, DROP COLUMN IF EXISTS trip_id;
--   DROP TABLE IF EXISTS delivery_trips;

CREATE TABLE IF NOT EXISTS delivery_trips (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id   BIGINT NOT NULL REFERENCES stores(id),
  rider_id   BIGINT NOT NULL REFERENCES users(id),
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at   TIMESTAMPTZ                       -- set when the rider has no orders left on the bike
);

CREATE INDEX IF NOT EXISTS idx_trips_rider_open ON delivery_trips (rider_id) WHERE ended_at IS NULL;

ALTER TABLE orders ADD COLUMN IF NOT EXISTS trip_id  BIGINT REFERENCES delivery_trips(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS stop_seq INTEGER CHECK (stop_seq > 0);

CREATE INDEX IF NOT EXISTS idx_orders_trip ON orders (trip_id) WHERE trip_id IS NOT NULL;
