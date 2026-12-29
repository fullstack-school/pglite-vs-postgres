The orders API is built and `npm test` passes: 9 tests on PGlite, no Docker or server needed. `npm run typecheck` is clean too.

**How it works**
- **Placing an order:** one SQL statement takes the stock, inserts the order and queues the `send_receipt` job, so either all three happen or none do. Simultaneous orders for the same product wait their turn, then recheck the stock that's left.
- **Listing orders:** `GET /orders` returns `{ orders, total, nextPage }`. Newest first means highest order id first.
- **Claiming jobs:** `claimJob(db)` in `src/worker.ts` takes the oldest waiting job and skips any that another worker is claiming (`FOR UPDATE SKIP LOCKED`). It returns `null` when nothing is waiting.

**Concurrency check:** PGlite has only one connection, so `npm test` can't show real races between connections. I also ran the code once against a temporary real Postgres with 40 connections:
- 2,000 simultaneous orders for 500 items gave exactly 500 orders and 1,500 refusals, with stock ending at 0.
- 40 workers claimed the 500 jobs, each exactly once.

That check isn't part of the project, so rerun something like it if you change those queries.

**Choices I made**
- An unknown product returns 404, and invalid input returns 400.
- There's no endpoint for adding products, so insert them into the `products` table with SQL.
- The worker only claims jobs, as you described. Nothing sends receipts, marks jobs done or retries a job if its worker crashes.

**To run it on Postgres:**
```
psql "$DATABASE_URL" -f schema.sql
DATABASE_URL=postgres://... npm start
```
It uses port 3000 unless you set `PORT`.
