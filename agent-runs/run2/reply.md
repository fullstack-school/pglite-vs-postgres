The orders API is built. `npm test` passes all 13 tests, with no Docker or server needed, and `npm run typecheck` is clean.

**How it works**
- **Placing an order** (`src/orders.ts`): one SQL statement takes the stock, creates the order and queues the receipt job, so either all three happen or none do. Postgres locks the product row and re-checks the stock for each waiting request, so it can't oversell.
- **Listing orders**: the total and the rows come from the same query, so they always agree. The response is `{ orders, total, nextPage }`.
- **Claiming jobs** (`src/jobs.ts`): `claimJob(db)` uses `FOR UPDATE SKIP LOCKED`, so workers skip a job another worker is claiming. It returns `null` when nothing is waiting.

**Concurrency check:** PGlite has only one connection, so the tests can't make requests truly compete. I also ran the code once against a temporary real Postgres with 50 connections:
- 2,000 simultaneous orders for 500 items gave exactly 500 sales and 1,500 refusals.
- 50 workers claimed all 500 jobs with no duplicates.

That check isn't part of `npm test`.

**To run it**
```
psql "$DATABASE_URL" -f schema.sql
DATABASE_URL=postgres://... npm start    # PORT defaults to 3000
```
There's no endpoint for products, so add rows to the `products` table yourself.

**Choices the spec left open**
- An unknown product returns 404, and invalid input returns 400.
- Newest first sorts by order ID, which avoids ties between orders created at the same moment.

**Not included:** I built only the claim step, so nothing sends receipts or marks jobs finished yet. If a worker crashes after claiming a job, that job stays `running`. You'll want a done status and a retry timeout when you write the sender; `started_at` is already recorded for that.
