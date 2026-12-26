# Clean architecture: how the code is organised

This page explains how QuickKart's code is organised and why, in a form you can walk an
interviewer through. It pairs with [architecture.md](architecture.md), which covers the
running system (containers, database, data model).

## 1. The repository at a glance

```
quickkart/
├── backend/            the API (Express 5 + TypeScript + PostgreSQL)
├── frontend/           the shop, admin and rider screens (React + TypeScript)
├── load-tests/         k6 load tests
├── scripts/            helper scripts (reset data, make admin, load test)
├── docs/               architecture, this guide, ADRs, scaling notes
├── docker-compose.yml  the whole system locally, one command
├── Dockerfile          the single container deployed to Render
└── render.yaml         Render deployment blueprint
```

## 2. The backend layers

```
backend/src/
├── server.ts            starts everything (migrations, HTTP server, jobs)
├── app.ts               builds the Express app: global middleware -> routes -> error handler
│
├── routes/              1. ROUTES        which URL goes to which controller, through which middleware
├── middleware/          2. MIDDLEWARE    authenticate, authorize, validate, rate limits, errors
├── controllers/         3. CONTROLLERS   HTTP in / HTTP out, nothing else
├── services/            4. SERVICES      business rules and transactions
├── repositories/        5. REPOSITORIES  SQL, and only SQL
│
├── validators/          Zod schemas used by the validate middleware
├── integrations/        outside services: payment gateway, email sender
├── realtime/            live updates (PostgreSQL NOTIFY -> Server-Sent Events)
├── jobs/                background jobs (outbox sender, payment expiry, refunds, ...)
├── cache/               Redis cache-aside for the catalog
├── database/            connection pool, transactions, migrations runner, seeding
├── templates/           email and SMS texts
├── config/              environment variables and business constants
├── utils/               small helpers: HttpError, session cookie, image type check
└── types/               shared TypeScript types
```

### The one rule: dependencies point down

```
  HTTP request
      │
      ▼
  routes  ──►  middleware  ──►  controller  ──►  service  ──►  repository  ──►  PostgreSQL
                                                    │
                                                    ├──►  integrations (Razorpay, email)
                                                    └──►  realtime, cache, notifications
```

- A **route** knows the URL and the middleware chain. No logic.
- A **controller** knows HTTP: `req`, `res`, status codes, cookies, headers. It calls one
  service function and sends the result. No SQL, no business rules.
- A **service** knows the business: "an order can only be cancelled before it leaves the
  store", "a rider can only pick up a packed order". It has no `req`/`res`, so the same
  function is used by an HTTP request, a background job and a test.
- A **repository** knows SQL. Each function is one query. No decisions.

A lower layer never imports a higher one: a service never touches `res`, a repository
never throws "you may not do this". That's what lets each layer change without breaking
the others.

### What each layer looks like

One feature, all five layers (cancelling an order):

| Layer | File | What it does |
|---|---|---|
| Route | `routes/order.routes.ts` | `router.post('/:id/cancel', validate({ params: IdParams }), orderController.cancelMine)` |
| Middleware | `middleware/authenticate.ts` (via `router.use`) and `validate.ts` | logged in? id a positive number? |
| Controller | `controllers/order.controller.ts` → `cancelMine` | takes the id and the user, calls the service, sends JSON |
| Service | `services/order.service.ts` → `cancelOrder` | one transaction: cancel if allowed, return stock and the slot place, queue the email, announce the change |
| Repository | `repositories/order.repository.ts` → `cancel`, plus `slot` and `inventory` repositories | the conditional `UPDATE` statements |

## 3. Middleware: authentication vs authorization vs validation

These three are different questions and live in different files:

| Middleware | File | Question | Fails with |
|---|---|---|---|
| `authenticate` | `middleware/authenticate.ts` | **Who are you?** Checks the JWT session cookie and loads the user's current role. | `401 unauthenticated` |
| `authorize('admin')` | `middleware/authorize.ts` | **Are you allowed?** Checks the role. Always after `authenticate`. | `403 forbidden` |
| `validate({ body, query, params })` | `middleware/validate.ts` | **Is the request well-formed?** Parses it with a Zod schema from `validators/`. | `400 validation_failed` |

Others:

| Middleware | Purpose |
|---|---|
| `rateLimiter.ts` | limits per IP and per user, counts shared through Redis (`429`) |
| `requestGuards.ts` | `requireIdempotencyKey` for checkout, `noStore` for the private cart |
| `errorHandler.ts` | the last middleware: turns any thrown error into a JSON response |
| `notFound.ts` | `404` for unknown routes |

How they read in a route file (`routes/admin.routes.ts`):

```ts
export const adminRoutes = Router();
adminRoutes.use(authenticate, authorize('admin'));   // every admin route: 401 / 403

adminRoutes.patch(
  '/orders/:id/status',
  validate({ params: IdParams, body: OrderStatusBody }),   // 400 if malformed
  orderController.changeStatus,                            // then the controller
);
```

## 4. A request traced through every file: placing an order

`POST /api/orders` with header `Idempotency-Key: <uuid>` and a JSON body.

1. **`app.ts`**: `express.json()` parses the body, `cookieParser()` reads the cookie, the
   general rate limit runs, then the request enters `routes/index.ts`, which sends
   `/orders` to `routes/order.routes.ts`.
2. **`routes/order.routes.ts`**:
   ```ts
   router.use(authenticate);
   router.post('/', checkoutLimiter, requireIdempotencyKey, validate({ body: CheckoutBody }), orderController.placeOrder);
   ```
   - `authenticate` sets `req.user` or answers 401.
   - `checkoutLimiter` allows 60 orders a minute per user (429 above that).
   - `requireIdempotencyKey` answers 400 if the header is missing.
   - `validate` checks the body against `validators/order.validator.ts` (400 if wrong).
     Unknown fields, like a fake `price`, are stripped.
3. **`controllers/order.controller.ts` → `placeOrder`**: blocks unverified emails (403),
   calls `checkoutService.placeOrder(userId, key, input)`, then sends `201` with the
   order, plus `Idempotent-Replayed: true` if it was a retry.
4. **`services/checkout.service.ts` → `placeOrder`**: the business logic, in ONE
   database transaction (`withTransaction`), retried on deadlock (`withRetry`):
   1. claim the idempotency key (`idempotency.repository.claim`): a retry gets the saved answer
   2. check the saved address is inside the store's delivery area (`location.service`)
   3. reserve a delivery slot (`slot.repository.reserve`): atomic, can't overbook
   4. take stock for each item in product-id order (`inventory.repository.takeStock`):
      atomic, can't oversell, fixed lock order prevents deadlocks
   5. insert the order and its lines (`order.repository`), remove them from the cart
   6. queue live updates (`realtime`) and the confirmation email (`notification.service`):
      both only happen if the transaction commits
   7. save the response with the idempotency key
5. **Repositories** run the SQL, for example `inventory.repository.takeStock`:
   ```sql
   UPDATE store_inventory SET stock = stock - $3
    WHERE store_id = $1 AND product_id = $2 AND is_listed AND stock >= $3
   RETURNING price_paise, stock
   ```
   No row back = not enough stock = the service throws `HttpError(409, 'out_of_stock')`,
   and the whole transaction rolls back.
6. **Errors**: anything thrown on the way (a `ZodError`, an `HttpError`) reaches
   `middleware/errorHandler.ts`, which sends the right status and `{ error: code }`.

## 5. Why this structure

| Benefit | Example in QuickKart |
|---|---|
| **One place for each kind of change** | A new validation rule goes in `validators/`; a query that's slow goes in `repositories/`; a rule change goes in `services/`. |
| **Business logic is reusable** | `orderService.cancelOrder` is used by the customer's cancel button, the admin's status change AND the payment-expiry job. |
| **Easy to test** | Services take plain values, not `req`/`res`. 213 tests run against the real app and database. |
| **Security is visible** | Who can call what is readable in the route files: `authenticate`, `authorize('rider')`, `validate(...)`. |
| **Transactions stay correct** | Repositories accept `db` (the pool or a transaction client), so the service decides which queries commit together. |
| **Outside services are swappable** | `integrations/paymentGateway.ts` has one interface with two implementations (Razorpay and a built-in test gateway); the services don't know which one runs. |

## 6. Questions an interviewer may ask

**"Why not put the SQL in the controller? It's less code."**
The controller would then mix three jobs: HTTP, rules and SQL. The checkout transaction is
seven steps; inside a controller it's hard to test, and the payment-expiry job couldn't
reuse the cancel logic without faking an HTTP request.

**"Why do repositories take a `db` argument?"**
A transaction belongs to ONE database connection. The service opens it
(`withTransaction(async (db) => ...)`) and passes `db` to every repository call, so all
the statements commit or roll back together. Using the shared pool inside a transaction
would silently run statements outside it.

**"What's the difference between authentication and authorization?"**
Authentication proves who you are (valid session, 401 if not). Authorization checks what
you may do (role, 403 if not). They're separate middleware, always in that order, so a
logged-out visitor gets 401, not a misleading 403.

**"Where does validation happen, and why there?"**
At the edge, in middleware, before the controller runs. Bad input never reaches the
business logic, every endpoint answers with the same 400 format, and the parsed values
(trimmed, defaulted, with unknown fields removed) are what the controller receives.

**"Is this a microservice architecture?"**
No: a **modular monolith**. One deployable API, with clear internal boundaries (one
service per area: auth, catalog, cart, checkout, orders, payments, riders). If one area
ever needs to scale on its own, those boundaries are where it would be split.
See [scaling.md](scaling.md).

**"Why layers by type (all controllers together) rather than by feature?"**
At this size, layer folders make the architecture obvious at a glance, and file names
keep features easy to find (`order.routes.ts` → `order.controller.ts` →
`order.service.ts` → `order.repository.ts`). With many more features, grouping by feature
(each with its own routes, controller, service and repository) would scale better.

**"How do errors work?"**
Any layer throws `new HttpError(409, 'out_of_stock')`. Express 5 passes errors from async
handlers to the error handler automatically, so there's no try/catch in controllers. The
handler also maps Zod errors to 400 and hides unexpected errors behind a 500.

## 7. The frontend

```
frontend/src/
├── main.tsx  App.tsx    entry point and the page routes
├── pages/               one file per screen area: shop, checkout, orders, account, rider, admin
├── components/          shared UI: header, product tile, quantity stepper, modal
├── features/            feature state + feature UI, one folder each:
│   ├── auth/              session (useAuth), RequireAuth guard
│   ├── cart/              cart reducer, server sync, cart drawer
│   ├── store/  location/  addresses/  payments/  live/
├── services/apiClient.ts   every call to the backend goes through here (errors -> ApiError)
├── types/api.ts            the shapes the backend returns
├── hooks/  utils/  styles/
```

The same idea as the backend: pages show things, features hold state and rules, and only
`services/apiClient.ts` knows how to talk to the server.
