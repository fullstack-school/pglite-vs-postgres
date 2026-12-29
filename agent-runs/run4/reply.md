The orders API is built, and `npm test` passes all 10 tests with no Docker or server. The TypeScript type check (`npm run typecheck`) is clean too.

**How it works**
- **Stock:** one `UPDATE … WHERE stock >= quantity` both checks and takes the stock, so simultaneous orders can't oversell. The order and its receipt job are saved in the same transaction. If any step fails, everything rolls back.
- **Order list:** the response is `{orders, total, nextPage}`. The count and the rows come from a single query, so they always agree.
- **Worker:** `claimNextJob(db)` in `src/jobs.ts` returns the oldest waiting job, or `null` if there are none. It uses `FOR UPDATE SKIP LOCKED`, so workers skip jobs that another worker is claiming.

**Concurrency check:** PGlite uses a single connection, so `npm test` can't show real lock contention. I also ran the app once against a temporary real Postgres with 50 connections:

| Test | Result |
|---|---|
| 500 simultaneous orders for 100 units | 100 accepted, 400 got a 409, stock ended at 0 |
| 300 simultaneous claims on 100 jobs | each job claimed exactly once |
| Claim while another worker held the oldest job | took the next job without waiting |

That check isn't part of the test suite, so rerun something similar if you change the locking queries.

**To run it:**
```
psql "$DATABASE_URL" -f schema.sql
DATABASE_URL=postgres://… npm start    # PORT defaults to 3000
```

**Good to know**
- An unknown product returns 404, and invalid input returns 400.
- There's no endpoint for products, so add them with SQL.
- As you specified, the worker only claims jobs. Nothing sends the receipt or marks a job finished yet, and if a worker crashes, its job stays `running`. You'll need a "done" status and a retry rule when you add sending.
