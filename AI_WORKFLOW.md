# How I built QuickKart with Claude

**Short version:** I built QuickKart with **Claude**, Anthropic's AI assistant, in two modes.

- **Days 1–7 (learning mode):** Claude acted as a tutor. It wrote a task sheet for each day, and I ran the experiments, answered its questions in my own words and pushed my work for review. Those 10 commits are under my name (`Revant`).
- **Batches A–C and the polish after them (delivery mode):** Claude generated larger change sets: live inventory, payments, the outbox, deployment, photos and the redesign. I applied them, ran the migrations and tests, and checked the app. These 24 commits are under a project identity, `QuickKart <dev@quickkart.local>`, not my personal account.

I'm stating this up front because the git history shows it. I'd rather explain how I worked with the AI than have someone discover it.

---

## Mode 1: learning with Claude as a tutor (Days 1–7)

The goal of this stage was to **understand** a backend, not just have one. It was split into seven "days". These were study units, not calendar days, and I worked through them quickly. Each one had a task sheet in `docs/dayN-tasks.md`:

| Day | What I worked through | Evidence |
|---|---|---|
| 1 | Docker images vs containers, volumes, ports, `.env`; schema design questions; SQL practice | `docs/notes.md`, `backend/database/queries/sql-practice.sql` |
| 2 | Catalog search: measured queries with and without a trigram index; keyset pagination | measurements table in `docs/notes.md` |
| 3 | Safe checkout: atomic stock and slot updates, idempotency keys; a race demo comparing a naive checkout with the real one | `npm run demo:race`, `test/support/naiveCheckout.ts` vs `services/checkout.service.ts` |
| 4 | Order history, cancel, admin APIs and reports | |
| 5 | React shop and admin dashboard | |
| 6 | Docker stack, Redis cache, k6 load tests | `docs/performance.md` |
| 7 | README, architecture, ADRs, scaling, interview prep | `docs/adr/`, `docs/interview-prep.md` |

**How each day ran:**

1. Claude gave me the tasks and the questions. The questions were "why" questions, for example: *why is price stored on `store_inventory` and not on `products`?* and *why store money as paise?*
2. I did the work myself in the terminal, then wrote answers **in my own words** in `docs/notes.md`.
3. If I was stuck for 25 minutes, I asked for "hint 1", not the answer.
4. I pushed and asked Claude to **review** ("Day 1 done, review"). Then it **quizzed** me.
5. On Day 7, Claude ran a **mock interview** using `docs/interview-prep.md`.

Here's an example of the kind of thing I wrote down myself (`docs/notes.md`, Day 2). An index helped a selective search hugely (19.4 ms down to 0.54 ms), but helped a 5,000-match search much less (37.9 ms down to 21.9 ms), because most of the time goes to fetching and sorting the rows. So you add an index for queries you actually run, after measuring.

## Mode 2: shipping with Claude as the code generator (Batches A–C)

Once the core was understood, I used Claude to move faster on the features around it:

- **Batch A:** live inventory (LISTEN/NOTIFY + SSE), product photos, numbered migrations, rate limits, background jobs, CI
- **Batch B:** online payments (pending order → webhook → expiry/refund), nearest store, addresses, email verification, password reset, a transactional outbox, riders
- **Batch C:** a one-container deploy on Render, seeding an empty database, email through Resend

After the batches came real product photos from Wikimedia Commons, 27 stores in 12 cities, and the redesign. The site is live at **https://quickkart-acdk.onrender.com**.

**How each batch ran:** the batch came with a task sheet (`docs/batch-a-tasks.md` and so on) that said what changed, the commands to run and what "done" looks like. For example, Batch A was done when the migrations applied cleanly and about 81 API tests passed. I applied the batch, ran the migrations and the test suite, tried the features in two browser windows, and committed.

## Guardrails: how I made sure generated code was right

- **Concurrency tests and a live race demo.** Ten buyers, one item in stock: the naive checkout creates 10 orders, the real one creates 1 and tells the other 9 "out of stock".
- **Load testing with k6**, with the results written up in `docs/performance.md`, including a flash-sale run on a single product with no overselling.
- **Database constraints as the last line of defence:** stock can't go negative even if the application code has a bug.
- **CI on every push:** API tests against a real PostgreSQL, the web build, and a Docker build.
- **11 Architecture Decision Records** (`docs/adr/`), so every significant choice has a written reason I can defend: hand-written SQL instead of an ORM, atomic conditional updates, idempotency keys in PostgreSQL, JWT in an httpOnly cookie, cache-aside for the catalog only, the outbox, and the others.

## What I can explain without the AI

- why **atomic conditional `UPDATE`s** prevent overselling and overbooking, and what a lost update is
- how the **idempotency key** stops a retried checkout from charging twice
- **trigram indexes** and **keyset pagination**, with my own measurements
- the **payment flow**: pending order, webhook, expiry and refund
- why notifications go through an **outbox** instead of being sent inside the request
- why the **cache** covers the catalog only and never stock

The 30-second pitch and the questions I practise are in `docs/interview-prep.md`.

## What I'd do differently

- **Commit everything under my own name**, with a `Co-authored-by` trailer for the AI. The `QuickKart <dev@quickkart.local>` identity makes 24 commits look like a bot's, and it hides who was responsible.
- **Use small pull requests**, as I did later in QuickServe, instead of large batches committed straight to `main`. Smaller changes are easier to review properly.
- **Take longer.** The project went from the first commit to the redesign in three days. The learning-mode stage (Days 1–7) is the part I understand most deeply, because I did that work myself.

---

*Back to the [README](README.md).*
