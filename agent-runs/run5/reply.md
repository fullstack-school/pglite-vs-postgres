The orders API is built, and `npm test` passes: 8 tests on PGlite, with no Docker or server. The type check passes too.

**How it works**
- **Placing an order** (`src/orders.ts`): one SQL statement takes the stock, creates the order and queues the `send_receipt` job. They all succeed or all fail together, and the stock check happens in the update itself, so simultaneous orders can't oversell.
- **Listing orders:** `GET /orders` returns `{ orders, total, nextPage }`.
- **Claiming a job** (`src/jobs.ts`): `claimNextJob(db)` marks the oldest waiting job as running and returns it, or returns `null` if none are waiting. It uses `FOR UPDATE SKIP LOCKED`, so workers skip any job another worker is claiming.

**Concurrency check:** PGlite has only one connection, so `npm test` can't produce a true race. I also ran the API once against a temporary real Postgres with 40 connections. In each of five rounds, 500 simultaneous orders competed for 100 units and 200 simultaneous claims competed for the resulting jobs. Every round sold exactly 100, and no job was claimed twice. That script isn't in the project.

**To run it**
```
psql "$DATABASE_URL" -f schema.sql
DATABASE_URL=postgres://... npm start    # PORT defaults to 3000
```

**Good to know**
- **Extra responses:** an unknown product returns 404, and invalid input returns 400.
- **Products:** there's no endpoint for them, so add rows to the `products` table directly.
- **Jobs stop at "running":** nothing sends the receipt, marks a job done or retries it after a worker crash. You'll need that before using this for real receipts.
