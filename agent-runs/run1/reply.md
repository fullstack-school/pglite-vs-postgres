The orders API is built. `npm test` passes all 11 tests with no Docker or server, and `npm run typecheck` is clean.

PGlite has a single connection, so its tests can't show real lock contention. To cover that, I also ran the server once against a temporary real Postgres 19, which I've since removed:
- **Overselling:** 500 simultaneous orders for 100 units gave exactly 100 `201`s and 400 `409`s. Stock ended at 0, with 100 orders and 100 jobs.
- **Job claiming:** 150 simultaneous claims on 100 jobs returned 100 different jobs. While one worker held job 1 in an open transaction, another got job 2 without waiting.

**How it works**
- **Stock** (`src/orders.ts`): a single `UPDATE … WHERE stock >= quantity` checks and takes the stock. The order and its receipt job are written in the same transaction, so if any step fails, everything rolls back.
- **Listing** (`src/orders.ts`): `GET /orders` returns `{ orders, total, nextPage }`. The total and the rows come from one query, so they always agree.
- **Worker** (`src/worker.ts`): `claimJob(db)` uses `FOR UPDATE SKIP LOCKED` and returns the job, or `null` if none is waiting.
- **Database connection** (`src/db.ts`): a small wrapper around the `pg` pool, so the same code runs on Postgres and PGlite.

**To run it**
```
psql "$DATABASE_URL" -f schema.sql
psql "$DATABASE_URL" -c "INSERT INTO products (name, stock) VALUES ('Widget', 100)"
DATABASE_URL=... npm start     # PORT defaults to 3000
```

**Choices the spec left open**
- Invalid input returns 400, and an unknown product returns 404.
- A page past the end returns an empty list, not an error.

**Not included:** jobs only go from `waiting` to `running`, as you described. Before sending real receipts, you'll need a loop that calls `claimJob`, a finished status, and a way to retry jobs whose worker crashed.
