Build a small orders API in TypeScript with Express and Postgres (the pg package).

- POST /orders {productId, quantity}: places an order and takes the stock. It never sells more than is in stock, even when many requests arrive at once. 409 when there isn't enough.
- GET /orders?page=1: ten orders per page, newest first, with the total count and the next page's number (null on the last page).
- Each order queues a "send receipt" job in the same transaction. A worker function claims the oldest waiting job and marks it running. Two workers never claim the same job.

Put the schema in schema.sql. Write tests with node:test that run on PGlite, so `npm test` needs no Docker and no server. Node 24 runs TypeScript directly. Finish when `npm test` passes.
