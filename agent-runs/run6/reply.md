The orders API is built, and `npm test` passes: 8 tests on PGlite, with no Docker or server needed. The typecheck is clean too.

**How it works**
- **Placing an order** (`src/orders.ts`): one SQL statement takes the stock, creates the order and queues the receipt job, so all three happen or none do. Simultaneous orders for a product wait their turn and recheck the stock that's left.
- **Listing orders** (`src/orders.ts`): returns `{ orders, total, nextPage }`. "Newest first" sorts by order id.
- **Claiming a job** (`src/worker.ts`): `claimJob(db)` marks the oldest waiting job as running and returns it, or returns `null` if none are waiting. It uses `for update skip locked`, so two workers can't take the same job.

**Concurrency check:** PGlite runs queries one at a time, so the simultaneous-order and worker tests can't produce real lock contention. I also ran the same code against a temporary PostgreSQL 19 with 40 connections. In each of 10 rounds, 1,000 simultaneous orders for 200 items sold exactly 200, and 400 simultaneous claims took each of the 200 jobs once. That check isn't part of the project.

**My choices where you didn't specify**
- An unknown product returns 404, and invalid input returns 400.
- A page past the end returns an empty list with the correct total.

**Not included**
- There's no endpoint for adding products, so insert them with SQL.
- Nothing calls `claimJob` in a loop or sends receipts yet.
- Jobs are only ever `waiting` or `running`, so a job stays `running` if its worker crashes. You'll want a "done" status and a retry rule when you build the sending part.

To run it against your own database:
```
psql "$DATABASE_URL" -f schema.sql
DATABASE_URL=... npm start    # PORT defaults to 3000
```
