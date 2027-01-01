# QuickKart

[![CI](https://github.com/revant123/quickkart/actions/workflows/ci.yml/badge.svg)](https://github.com/revant123/quickkart/actions/workflows/ci.yml)

**Live demo: [quickkart-acdk.onrender.com](https://quickkart-acdk.onrender.com)** (free hosting: the first visit after a quiet spell takes about a minute to wake up)

**Built with AI assistance:** I used Claude as a tutor for the core and as a code generator for later features. [How I worked with it →](AI_WORKFLOW.md)

A multi-store quick-commerce platform, inspired by 10-minute grocery delivery apps.
Customers find the dark store that delivers to them, pick a 30-minute delivery slot, and pay
online (Razorpay) or in cash; store staff pack orders and riders deliver them. Built to show what goes wrong when many people
buy the same thing at once, and how to prevent it.

![The QuickKart shop](docs/images/shop.png)

**Stack:** React + TypeScript (Vite, React Router, TanStack Query) · Node.js 24 + Express 5 ·
PostgreSQL 18 · Redis · Server-Sent Events · Razorpay (test mode) · JWT · Docker Compose · nginx ·
GitHub Actions · Render · Vitest · Supertest · k6

**Three apps in one website:** the customer store, the admin dashboard and the rider app.
**229 passing tests:** 218 API tests (including race conditions) and 11 website tests.

## What it does

- **Shop**: browse 50,000 products across 27 dark stores in 12 cities, search, filter by aisle, cart, checkout
  with delivery slots, order history, cancel before dispatch. Works on phones.
- **Location, all of India**: find the store that delivers to you by GPS or any of India's
  ~19,000 pincodes (7 km radius); saved addresses with one default; checkout refuses
  addresses a store can't reach. Admins open new stores at any pincode from the admin area.
  Stores in Delhi NCR, Mumbai, Bengaluru, Chennai, Hyderabad, Pune, Kolkata, Kanpur, Lucknow,
  Jaipur, Ahmedabad and the Chandigarh tricity.
- **Payments**: pay online with Razorpay (test mode) or cash on delivery. Unpaid orders
  release their stock after 15 minutes; money for a cancelled order is refunded automatically.
- **Accounts**: email verification, password reset by email, "log out of all devices".
- **Instant login (demo mode)**: buttons on the login page for a sample customer, admin or rider. Every store
  has its own random people (5 customers, 2 admins, 3 riders). `DEMO_LOGIN=false` turns it off.
- **Notifications**: emails and SMS for every step (placed, on its way with the rider's name,
  delivered, cancelled, refunded), sent through a transactional outbox with retries.
- **Riders**: a phone-friendly Deliveries page; riders pick up packed orders (one rider per
  order, even if five tap at once), carry up to 3 orders on one trip when the extra stop adds at
  most 5 minutes, get directions, mark delivered and cash collected.
- **Live**: stock, "only 3 left" warnings, delivery-slot places and order status update on
  screen the moment they change, with no reload. If an item in your cart sells out, the
  cart tells you.
- **Pictures**: a real photo for each of the 40 product kinds (freely licensed, from
  Wikimedia Commons, credited on the Photo credits page); staff can upload their own photo
  for any product.
- **Admin**: move orders through packed → out for delivery → delivered (new orders appear
  live), adjust stock and prices, upload photos, hide products, open delivery slots, see
  sales and best sellers.

| Checkout | Order tracking |
|---|---|
| ![Checkout](docs/images/checkout.png) | ![Order page](docs/images/order.png) |

| Admin: orders | Admin: sales |
|---|---|
| ![Admin orders](docs/images/admin-orders.png) | ![Admin sales](docs/images/admin-sales.png) |

| Live: another shopper bought the last one | Admin: stock, prices and photos |
|---|---|
| ![Cart warns the item just sold out](docs/images/live-sold-out.png) | ![Admin stock with photo upload](docs/images/admin-stock.png) |

| Nearest store by pincode or GPS | Waiting for payment, items held |
|---|---|
| ![Location picker](docs/images/location.png) | ![Order awaiting payment](docs/images/awaiting-payment.png) |

| Rider's phone |
|---|
| ![Rider deliveries page](docs/images/rider.png) |

## Engineering challenges solved

| Problem | What could go wrong | Solution | Proof |
|---|---|---|---|
| Last item purchased twice | 10 people buy the last carton; all 10 succeed | Atomic conditional `UPDATE … WHERE stock >= qty` inside one transaction, fixed lock order | [race demo](backend/test/race-demo.test.ts), [checkout tests](backend/test/checkout.test.ts) |
| Duplicate checkout requests | The phone retries after a timeout and the customer is charged twice | Idempotency keys, saved in the same transaction as the order | checkout tests 3–5 |
| Too many delivery bookings | A slot for 5 gets 8 orders | Atomic `UPDATE … WHERE booked < capacity` + `CHECK (booked <= capacity)` | checkout test 2 |
| Same product in different stores | Prices and stock differ per store | `store_inventory` junction table keyed by (store, product) | [schema](backend/database/migrations/0001_baseline.sql) |
| Slow product search | Every search scans 50,000 products | Trigram index (19 ms → 0.5 ms for a rare term), keyset pagination | [EXPLAIN script](backend/database/queries/search-explain.sql) |
| Repeated expensive reads | Popular searches sort hundreds of rows every time | Redis cache-aside with versioned keys; checkout never reads the cache | [cache tests](backend/test/cache.test.ts) |
| Setup differs between machines | "Works on my machine" | Docker Compose: one command, health checks, volumes | [docker-compose.yml](docker-compose.yml) |
| Shoppers see out-of-date stock | Someone buys an item another shopper is looking at | `pg_notify` inside the transaction (sent only on commit) → `LISTEN` in every API container → Server-Sent Events to browsers | [live tests](backend/test/live.test.ts) |
| Password guessing and abuse | Bots hammer login or checkout | Rate limits shared across containers via Redis; 429 with `RateLimit` headers | [security tests](backend/test/security.test.ts) |
| Sessions can't be revoked | A stolen token or a removed admin keeps working | Token version + role checked against the database on every request; "log out everywhere" | security tests |
| Changing the schema of a live database | Editing tables by hand on each machine | Numbered migrations applied at start-up under an advisory lock | [migrations](backend/database/migrations/) |
| Paying online without overselling or blocking | Stock locked while a gateway responds; a closed tab loses a paid order | Reserve in one transaction (`PENDING_PAYMENT`), call the gateway outside it, confirm by HMAC signature AND webhook (deduplicated), expire after 15 min, refund late money | [payment tests](backend/test/payments.test.ts), [ADR 0008](docs/adr/0008-online-payments-pending-order-webhook-expiry-refund.md) |
| Emails that lie | "Order placed" sent for an order that rolled back, or never sent | Transactional outbox: message saved in the same transaction, sent by a job with retries | [outbox tests](backend/test/outbox.test.ts), [ADR 0009](docs/adr/0009-notifications-through-a-transactional-outbox.md) |
| Two riders, one order | Five riders tap "Pick up" together | Conditional `UPDATE ... WHERE status = 'PACKED' AND rider_id IS NULL`: exactly one wins | [rider tests](backend/test/rider.test.ts) |
| Delivering too far | A Mohali store accepts a Zirakpur address | Haversine distance in SQL, checked at checkout (and in the browser first) | [location tests](backend/test/location.test.ts) |

### The race condition, live

```bash
cd backend && npm run demo:race
```
```
NAIVE: 10 buyers, 1 in stock -> 10 orders created, stock now 0   <-- OVERSOLD by 9
REAL:  10 buyers, 1 in stock -> 1 order created, 9 told "out of stock", stock now 0   <-- CORRECT
```
The naive version reads stock, checks it, then writes. All 10 requests read "1" before any
of them writes (a *lost update*). The real version checks inside the UPDATE: PostgreSQL locks
the row, makes the next request wait, then re-checks the condition on the new value.

## Performance

k6 load tests through nginx, Docker on a laptop ([details](docs/performance.md)):

| Scenario | Result |
|---|---|
| 50 shoppers browsing, cache on / off | p95 **7.7 ms** / 14.1 ms, 0 errors |
| Flash sale on ONE product, 20 orders/s | 901/901 orders placed, p95 16 ms |
| Flash sale on ONE product, 50 orders/s | **2,250/2,250 placed, no oversell**, p95 46 ms |
| Search "paneer", 50 concurrent connections | 155 req/s → **1,528 req/s** with Redis, stock always fresh |
| Another shopper's purchase shows on screen | **~15 ms** (live updates, measured in a real browser) |

The jump from 16 ms to 46 ms is **hot-row contention**: every flash-sale order locks the same
stock row, so they go one at a time. More API servers can't fix that; [scaling.md](docs/scaling.md)
explains what would.

## Architecture

```mermaid
flowchart LR
  browser["Browser<br/>React app"] -->|":8080"| web["nginx<br/>static files + /api proxy"]
  web --> api["Express API<br/>stateless, scalable"]
  api -->|"transactions"| db[("PostgreSQL<br/>source of truth")]
  api -.->|"catalog cache, rate limits"| redis[("Redis")]
  db -.->|"NOTIFY on commit"| api
  api -.->|"live updates (SSE)"| browser
  api -.->|"emails, SMS (outbox)"| mail["Resend"]
  api <-->|"payments, webhooks"| rzp["Razorpay"]
```

More diagrams (data model, checkout sequence, order state machine): [docs/architecture.md](docs/architecture.md).
How the code is organised (routes → middleware → controllers → services → repositories), with one request traced through every layer: [docs/clean-architecture.md](docs/clean-architecture.md).
Design decisions and their trade-offs: [docs/adr/](docs/adr/).

## Persistent Shopping Cart Architecture

A logged-in customer's cart is saved in PostgreSQL. It survives logging out, closing the browser, switching device and being away for days. Guests still keep a cart in their own browser, and it is merged into the saved cart when they log in.

### How the cart worked before

- The cart was React state (`CartProvider` + `cartReducer`), saved only in the browser's `localStorage` under `qk.cart`. There was no cart table and no cart API.
- Checkout read that browser state and posted the items to `POST /api/orders`. The order transaction re-read prices and took stock atomically, so the order itself was always correct.
- The cart was lost when the customer switched browser or device, cleared site data, or used a private window. The server never knew the cart existed. Logging out did not clear the browser copy; it simply stayed on that browser.

### What is new

| Area | Implementation |
|---|---|
| Database | Migration `0008_persistent_cart.sql`: `carts`, `cart_items`, `cart_merges` |
| Server logic | `backend/src/services/cart.service.ts` (all cart rules), `repositories/cart.repository.ts` (SQL), `routes/cart.routes.ts` + `validators/cart.validator.ts` (HTTP, validation) |
| Checkout | `placeOrder` removes the ordered lines from the saved cart, in the same transaction as the order |
| Browser | `CartProvider` syncs with the server when logged in; `CheckoutCartSummary` on checkout; `CartLineStatus` shared with the drawer |

### PostgreSQL schema

```mermaid
erDiagram
  users ||--o| carts : "has one active cart"
  stores ||--o{ carts : "cart is for one store"
  carts ||--o{ cart_items : "holds"
  products ||--o{ cart_items : "is in"
  users ||--o{ cart_merges : "guest merges applied"
  carts {
    bigint id PK
    bigint user_id UK "one cart per customer"
    bigint store_id FK "NULL until a store is chosen"
    timestamptz updated_at
  }
  cart_items {
    bigint id PK
    bigint cart_id FK
    bigint product_id FK
    int quantity "CHECK 1..20"
    int price_seen_paise "price the customer last accepted"
    timestamptz added_at
    timestamptz updated_at
  }
  cart_merges {
    bigint user_id PK
    uuid merge_id PK "one per guest cart"
  }
```

- `carts.user_id` is `UNIQUE`: a customer has one cart.
- `cart_items (cart_id, product_id)` is `UNIQUE`: a product appears once per cart. Adding it again adds to the quantity.
- `quantity` is checked to be 1 to 20, the same limit as checkout.
- `carts.store_id` is part of the design beyond the spec: stock and prices are per store, so a cart belongs to one store.
- `price_seen_paise` is a snapshot. A price change is detected by comparing it with the store's current price.
- Nothing reserves stock. Stock is only taken by the order transaction, as before.
- Cart rows are deleted when the user is deleted (`ON DELETE CASCADE`). Nothing expires them.

### The cart rules (`service.ts`)

1. **Reads re-check everything.** Every `GET /api/cart` joins `store_inventory`, so prices and stock are today's values. Each line gets a status:
   - `ok`: in stock in the quantity shown.
   - `limited`: in stock, but fewer units than the cart holds. `availableQty` says how many are left.
   - `out_of_stock`: stock is 0. The line stays in the cart, flagged.
   - `unavailable`: the store no longer lists the product. The line stays in the cart, flagged.
2. **Price changes** show when the current price differs from `price_seen_paise`. `POST /api/cart/validate` with `acknowledgePrices: true` accepts the new prices.
3. **Checkout is blocked** while any line is not `ok` (`summary.canCheckout`).
4. **Every change locks the customer's cart row** (`SELECT … FOR UPDATE`). Two tabs or devices changing one cart run one after the other.
5. **Adding from another store** starts the cart again from that store, because stock and prices differ per store. This matches the old browser behaviour.
6. **The order is priced by the server.** `placeOrder` still takes item quantities from the request, but it reads each price from `store_inventory` and takes stock with a conditional `UPDATE` in the same transaction. A price or quantity sent by the browser is never trusted.
7. **Ordered lines leave the cart** in the same transaction as the order. If the order rolls back, the lines stay.

### Guest carts and login synchronisation

- A guest's cart stays in `localStorage` (`qk.cart`), as before.
- On login the browser sends `POST /api/cart/merge` with its guest items and a `mergeId` (a UUID created once per guest cart).
  - The same product in both carts is added together, capped at 20.
  - Products the store no longer lists are skipped and named in a notice.
  - If the saved cart already holds items from a different store, the saved cart is kept, and the guest items are skipped and named in a notice.
  - `cart_merges` records the `mergeId`. A retried merge with the same id changes nothing, so a lost reply can't double the quantities.
- The browser clears its guest cart only after the server accepts the merge. If the merge fails, the guest cart is kept and the merge is tried again on the next visit or login.
- Logging out never touches the saved cart. The browser goes back to its own guest cart.

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as Express API
  participant D as PostgreSQL
  B->>A: POST /api/auth/login
  B->>A: POST /api/cart/merge {mergeId, storeId, items}
  A->>D: claim mergeId (INSERT … ON CONFLICT DO NOTHING)
  alt mergeId is new
    A->>D: lock cart row, validate products, add quantities (cap 20)
    A-->>B: cart + skipped items
    B->>B: clear guest cart, show any skipped items
  else mergeId already used (retry)
    A-->>B: current cart, replayed: true (nothing added twice)
  end
  Note over B,A: If the request fails, the guest cart stays in localStorage and the merge retries later.
```

### Revalidation: when it happens

- When the cart is loaded after login.
- When the page is shown again (`visibilitychange`), so a returning customer sees today's stock and prices.
- When the cart drawer is opened.
- When the checkout page opens, and again before payment (the order transaction checks stock and price regardless).

### Checkout cart summary

`CheckoutCartSummary` sits in the order panel, beside the address, slot and payment sections, which are unchanged.

- Each line shows the thumbnail, name, unit, quantity × price, line total, and a Remove link.
- Problem lines are tinted red: an **Out of stock** badge, "Only N left" with a **Change to N** button, or "Not sold here".
- A price change shows the old and new price, with **Accept new prices**.
- Subtotal counts only lines that can be bought. **Edit cart** opens the drawer.
- Desktop: the list is always open. Phones: a collapsible header shows the item count, problems and subtotal.
- Pay is disabled while any line is not `ok`.

### API endpoints

All require a logged-in customer (`requireAuth`). Responses are `Cache-Control: no-store`.

| Method | Path | Body | Result |
|---|---|---|---|
| GET | /api/cart | – | Cart with today's prices, stock and statuses |
| POST | /api/cart/items | `{storeId, productId, quantity?}` | Cart after adding. 409 `out_of_stock`, `product_not_available` |
| PATCH | /api/cart/items/:itemId | `{quantity}` (1–20) | Cart. 404 `cart_item_not_found` (also for another customer's item) |
| DELETE | /api/cart/items/:itemId | – | Cart. 404 if not yours |
| DELETE | /api/cart | – | Empty cart |
| POST | /api/cart/merge | `{mergeId (uuid), storeId, items[]}` | `{cart, skipped, replayed}` |
| POST | /api/cart/validate | `{acknowledgePrices?}` | Revalidated cart; accepts prices if asked |

Bad input returns 400 `validation_failed`. Unknown ids return 404. Prices and stock sent by the browser are ignored.

### Browser state: one cart, two modes

- `CartProvider` owns the one cart state. Guests use the browser copy; logged-in customers use the server's copy.
- Changes appear at once (optimistic). They are then sent through one queue, in order. The screen follows only the **last** server reply, so an older reply can't undo a newer click.
- Replies from before a login or logout are ignored.
- Server failures show a message and reload the server's version, so the screen never disagrees with the database for long.

### Security

- Every route is behind `requireAuth`. There is no route that takes a cart id from the client.
- Ownership is part of each query (`WHERE ca.user_id = $1`), so one customer can't change another's item. Other customers' item ids return 404, which reveals nothing.
- Input is validated with zod: ids are positive integers, quantities are 1 to 20, merge ids are UUIDs.
- The client never sends a price that the server uses.

### Concurrency

- Cart changes lock the cart row first. Concurrent changes from one customer run in sequence.
- Adding a product uses `INSERT … ON CONFLICT (cart_id, product_id) DO UPDATE`, so two simultaneous adds make one line, not two. Tested with 10 concurrent adds.
- Stock is only changed by the order transaction, which uses the same conditional `UPDATE` as before.

### Migration

Run automatically on API start-up (`MIGRATE_ON_START`), or manually:

```bash
cd backend && npm run migrate
```

The migration only adds tables, so existing users, products and orders are unchanged. It has no existing carts to convert: carts start empty and fill as customers shop. The rollback statement is in the migration's header comment (`DROP TABLE cart_merges, cart_items, carts`). Migrations only move forward, so the rollback is for emergencies only.

### Testing

```bash
cd backend && npm test     # includes test/cart.test.ts (28 cart tests)
cd frontend && npm test     # cart reducer, server state and checkout rules
```

`test/cart.test.ts` covers: add, change quantity, remove, clear; surviving logout, another device, two days and three weeks; ownership; concurrent adds; out-of-stock, limited, unavailable and price-change states; price acknowledgement; checkout using the database price; ordered lines leaving the cart; guest merge (combining, retries, another store, unavailable products, the cap of 20); input validation.

A browser test (not in the repo) drove the running app with Playwright: guest cart, login merge, reopen in a new browser context, logout and login, a second device, the out-of-stock block, the price-change notice, the limited-stock block, rapid clicks and revalidation on return. All 19 checks passed.

## Run it

### With Docker (one command)

You need Docker Desktop and Git.
```bash
cp .env.example .env
docker compose up -d --build
docker compose exec -T db psql -U quickkart -d quickkart < backend/database/seeds/seed.sql   # sample data, once
```
Open **http://localhost:8080**, choose **Log in**, then **Customer login**, **Admin login** or **Rider login**.
To use an account of your own instead: register, then run `docker compose logs api | grep -A3 "Confirm your email"`
and open the link printed there. To use the admin area, run
`bash scripts/make-admin.sh you@example.com` and refresh the page. Riders are added from
Admin → Riders.

Online payments use QuickKart's built-in test gateway until you put Razorpay **test** keys in
`.env` (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`); then Razorpay's real window opens. Pay with
UPI id `success@razorpay`.

| Service | Role | Reachable at |
|---|---|---|
| web | nginx: serves the React app, forwards `/api` | http://localhost:8080 |
| api | Express API; scale with `docker compose up -d --scale api=3` | only through nginx |
| db | PostgreSQL 18, data in the `pgdata` volume | localhost:5432 |
| redis | catalog cache, shared rate-limit counters | inside Docker only |
| k6 | load tester | `bash scripts/load-test.sh catalog` or `checkout` |

### For development (live reload)

You need Node.js 24 too.
```bash
cp .env.example .env && cp backend/.env.example backend/.env
docker compose up -d db
cd backend && npm install && npm run dev        # applies migrations, then http://localhost:4000/api/health
docker compose exec -T db psql -U quickkart -d quickkart < backend/database/seeds/seed.sql   # sample data, once
cd frontend && npm install && npm run dev        # http://localhost:5173 (second terminal)
```
Schema changes are numbered files in `backend/database/migrations/`; the API applies new ones when it starts
(or run `npm run migrate`).
Wipe all data and reload the samples: `bash scripts/reset-data.sh`.

To see the SQL behind each request, start the API with `QUERY_LOG=all` (or `slow`: 200 ms or more, plus failures).
Values are never logged, only `$1`, `$2`. Then: `docker compose logs api | grep "\[query\]"`.

### On the internet (Render, free plan)

`render.yaml` describes the whole deployment: one Docker web service (the API also serves
the website), PostgreSQL and Redis. Render dashboard → **New → Blueprint** → this repo, then
fill in the secrets it asks for. Render deletes a free database 30 days after it is created; point the
service at a new one and it fills itself with sample data again (`SEED_ON_EMPTY`). Migrations, sample data and delivery slots set themselves
up. Every push to `main` redeploys. Step by step: [docs/batch-c-tasks.md](docs/learning-log/batch-c-tasks.md);
the trade-offs: [ADR 0011](docs/adr/0011-deploying-as-one-container-on-render.md).

## Tests

```bash
docker compose --profile test up -d db-test   # throwaway test database
cd backend && npm test                            # 218 API tests: checkout, cart, payments, riders, outbox, accounts, live, ...
cd frontend && npm test                            # cart logic, server cart state, checkout rules
```
Concurrency tests fire 10 simultaneous requests and check the database afterwards.
Redis tests run when a Redis is available: `TEST_REDIS_URL=redis://localhost:6380 npm test`.

<details>
<summary><b>API reference</b></summary>

| Method | Path | Auth | Success | Errors |
|---|---|---|---|---|
| GET | /api/health | – | 200 | 500 |
| POST | /api/auth/register | – | 201 | 400, 409 |
| POST | /api/auth/login | – | 200 | 400, 401 |
| GET | /api/auth/demo | – | 200 `{enabled}` | |
| POST | /api/auth/demo-login `{role, storeId?}` | – | 200 | 400, 404 (demo mode off), 429 |
| POST | /api/auth/logout | user | 204 | 401 |
| GET | /api/auth/me | user | 200 | 401 |
| GET | /api/stores | – | 200 | |
| GET | /api/categories | – | 200 | |
| GET | /api/stores/:storeId/slots | – | 200 | 400, 404 |
| GET | /api/stores/:storeId/products?q=&category=&limit=&cursor= | – | 200 | 400, 404 |
| GET | /api/cart | user | 200 | 401 |
| POST | /api/cart/items | user | 200 | 400, 401, 404, 409 |
| PATCH | /api/cart/items/:itemId | owner | 200 | 400, 401, 404 |
| DELETE | /api/cart/items/:itemId | owner | 200 | 401, 404 |
| DELETE | /api/cart | user | 200 | 401 |
| POST | /api/cart/merge | user | 200 | 400, 401, 404 |
| POST | /api/cart/validate | user | 200 | 400, 401 |
| POST | /api/orders (header `Idempotency-Key`) | user | 201 | 400, 401, 409, 422 |
| GET | /api/orders | user | 200 | 401 |
| GET | /api/orders/:id | owner | 200 | 401, 404 |
| POST | /api/orders/:id/cancel | owner | 200 | 401, 404, 409 |
| GET | /api/admin/stores/:storeId/inventory | admin | 200 | 401, 403, 404 |
| PATCH | /api/admin/stores/:storeId/inventory/:productId | admin | 200 | 400, 403, 404, 409 |
| POST | /api/admin/stores/:storeId/slots | admin | 201 | 400, 403, 409 |
| GET | /api/admin/orders, /api/admin/orders/:id | admin | 200 | 401, 403, 404 |
| PATCH | /api/admin/orders/:id/status | admin | 200 | 400, 403, 404, 409 |
| GET | /api/admin/reports/sales, /top-products, /slots | admin | 200 | 400, 403 |
| POST | /api/auth/logout-all | user | 204 | 401 |
| GET | /api/stores/:storeId/live | – | 200 (event stream) | 404 |
| GET | /api/orders/live | user | 200 (event stream) | 401 |
| GET | /api/admin/live | admin | 200 (event stream) | 401, 403 |
| GET | /api/products/:id/image | – | 200 | 404 |
| POST, DELETE | /api/admin/products/:id/image (multipart `image`) | admin | 201, 200 | 403, 404, 413, 415 |
| GET | /api/stores/nearest?pincode= or ?lat=&lng= | – | 200 | 400, 404 |
| GET | /api/pincodes/:pincode | – | 200 | 400, 404 |
| GET, POST | /api/me/addresses | user | 200, 201 | 400, 404, 409 |
| PATCH, DELETE | /api/me/addresses/:id | user | 200, 204 | 400, 404 |
| POST | /api/auth/verify-email, /resend-verification | –, user | 200, 202 | 400, 409 |
| POST | /api/auth/forgot-password, /reset-password | – | 202, 204 | 400 |
| POST | /api/orders/:id/payment | owner | 200 | 404, 409, 502 |
| POST | /api/orders/:id/payment/verify | owner | 200 | 400, 404, 409 |
| POST | /api/payments/razorpay/webhook | Razorpay (signed) | 200 | 400 |
| GET | /api/rider/orders, /api/rider/live | rider | 200 | 401, 403 |
| POST | /api/rider/orders/:id/pickup, /deliver | rider | 200 | 404, 409 |
| GET, POST, DELETE | /api/admin/riders | admin | 200, 204 | 403, 404, 409 |
| GET, POST, PATCH | /api/admin/stores, /api/admin/stores/:id | admin | 200, 201 | 403, 404, 409 |

401 = not logged in; 403 = logged in but not allowed; 404 for someone else's order (doesn't
reveal that it exists); 409 = valid request that conflicts with current state; 429 = rate limited.
</details>

<details>
<summary><b>Project structure</b></summary>

```
backend/                         Express 5 + TypeScript API (clean, layered architecture)
  src/
    server.ts                    entry point: migrate, listen, start jobs, graceful shutdown
    app.ts                       builds the Express app: global middleware -> routes -> errors
    routes/                      the API map: URL + middleware chain -> controller
    middleware/                  authenticate (401), authorize (403), validate (400),
                                 rate limits (429), idempotency key, error handler, 404
    controllers/                 HTTP layer: read request, call ONE service, send response
      admin/                     admin-only controllers (stores, stock, orders, riders, reports)
    services/                    business rules + transactions (checkout, cart, payments, ...)
    repositories/                the only layer with SQL, one file per table/area
    validators/                  Zod schemas for every request body, query and URL param
    integrations/                outside services: Razorpay / test gateway, email sender
    realtime/                    pg_notify -> LISTEN -> Server-Sent Events to browsers
    jobs/                        background jobs, one instance at a time (advisory locks)
    cache/                       Redis cache-aside with versioned keys and safe fallback
    database/                    pool, withTransaction, withRetry, migrations runner, seeding
    templates/                   email and SMS texts
    config/                      environment variables (validated) and business constants
    utils/                       HttpError, session cookie (JWT), image type sniffing
    types/                       shared TypeScript types (SessionUser, Role)
  database/
    migrations/                  the schema, as numbered SQL files
    seeds/                       50,000 realistic sample products
    queries/                     SQL scripts for practice and EXPLAIN
  test/                          Vitest + Supertest (218 tests), including concurrency tests
frontend/                        React + TypeScript app
  src/
    pages/                       shop, checkout, orders, account, rider, admin dashboard
    components/                  shared UI pieces (header, product tile, modal, ...)
    features/                    feature state and UI: auth, cart, store, location,
                                 addresses, payments, live updates
    services/                    apiClient: every call to the backend goes through here
    hooks/  utils/  types/  styles/
load-tests/                      k6 scripts: catalog browsing, flash-sale checkout
scripts/                         load-test, reset-data, make-admin, try-checkout
docs/                            architecture, clean architecture guide, ADRs, scaling
```
</details>

## What I'd do next

- A real SMS provider; reconcile with Razorpay before expiring an order.
- Automatic rider assignment from live rider locations.
- Split hot stock into buckets for flash sales ([scaling.md](docs/scaling.md)).
