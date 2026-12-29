import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../src/app.ts";
import { claimJob } from "../src/worker.ts";

// PGlite has a single connection, so it runs queries one at a time. The
// "at once" tests check outcomes, not row locking between connections.
let db: PGlite;
let server: Server;
let url: string;

before(async () => {
  db = new PGlite();
  await db.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
  server = createApp(db).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  url = `http://localhost:${(server.address() as AddressInfo).port}/orders`;
});

after(async () => {
  server?.closeAllConnections();
  server?.close();
  await db?.close();
});

beforeEach(async () => {
  await db.exec("TRUNCATE products, orders, jobs RESTART IDENTITY");
});

async function addProduct(stock: number): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    "INSERT INTO products (name, stock) VALUES ('Widget', $1) RETURNING id",
    [stock],
  );
  return rows[0].id;
}

const post = (body: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

async function state() {
  const { rows } = await db.query(
    `SELECT (SELECT sum(stock)::int FROM products) AS stock,
            (SELECT count(*)::int FROM orders) AS orders,
            (SELECT count(*)::int FROM jobs) AS jobs`,
  );
  return rows[0];
}

test("placing an order takes the stock and queues a receipt", async () => {
  const productId = await addProduct(5);
  const res = await post({ productId, quantity: 2 });
  assert.equal(res.status, 201);
  const order: any = await res.json();
  assert.equal(order.productId, productId);
  assert.equal(order.quantity, 2);
  assert.ok(!Number.isNaN(Date.parse(order.createdAt)));
  assert.deepEqual(await state(), { stock: 3, orders: 1, jobs: 1 });

  const { rows } = await db.query("SELECT type, order_id, status FROM jobs");
  assert.deepEqual(rows, [{ type: "send_receipt", order_id: order.id, status: "waiting" }]);
});

test("the last of the stock can be sold, then orders get 409 and change nothing", async () => {
  const productId = await addProduct(3);
  assert.equal((await post({ productId, quantity: 4 })).status, 409);
  assert.deepEqual(await state(), { stock: 3, orders: 0, jobs: 0 });
  assert.equal((await post({ productId, quantity: 3 })).status, 201);
  assert.equal((await post({ productId, quantity: 1 })).status, 409);
  assert.deepEqual(await state(), { stock: 0, orders: 1, jobs: 1 });
});

test("many orders at once never oversell", async () => {
  const productId = await addProduct(10);
  const responses = await Promise.all(Array.from({ length: 50 }, () => post({ productId, quantity: 1 })));
  assert.equal(responses.filter((r) => r.status === 201).length, 10);
  assert.equal(responses.filter((r) => r.status === 409).length, 40);
  assert.deepEqual(await state(), { stock: 0, orders: 10, jobs: 10 });
});

test("if the job cannot be queued, the order and stock are rolled back", async (t) => {
  const productId = await addProduct(5);
  t.mock.method(console, "error", () => {});
  await db.exec("ALTER TABLE jobs ADD CONSTRAINT reject_all CHECK (false)");
  try {
    assert.equal((await post({ productId, quantity: 1 })).status, 500);
  } finally {
    await db.exec("ALTER TABLE jobs DROP CONSTRAINT reject_all");
  }
  assert.deepEqual(await state(), { stock: 5, orders: 0, jobs: 0 });
});

test("bad orders are rejected", async () => {
  const productId = await addProduct(5);
  for (const body of [
    {},
    { productId },
    { productId, quantity: 0 },
    { productId, quantity: -1 },
    { productId, quantity: 1.5 },
    { productId, quantity: "1" },
    { productId, quantity: 2 ** 31 },
    "{not json",
  ]) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await fetch(url, { method: "POST" })).status, 400);
  assert.equal((await post({ productId: 999, quantity: 1 })).status, 404);
  assert.deepEqual(await state(), { stock: 5, orders: 0, jobs: 0 });
});

async function getPage(query = "") {
  const res = await fetch(url + query);
  assert.equal(res.status, 200);
  const body: any = await res.json();
  return { ids: body.orders.map((o: any) => o.id), total: body.total, nextPage: body.nextPage };
}

async function addOrders(count: number) {
  const productId = await addProduct(0);
  await db.query(
    "INSERT INTO orders (product_id, quantity) SELECT $1::int, 1 FROM generate_series(1, $2::int)",
    [productId, count],
  );
}

test("orders are listed newest first, ten per page", async () => {
  await addOrders(21);
  const first = { ids: [21, 20, 19, 18, 17, 16, 15, 14, 13, 12], total: 21, nextPage: 2 };
  assert.deepEqual(await getPage(), first);
  assert.deepEqual(await getPage("?page=1"), first);
  assert.deepEqual(await getPage("?page=2"), { ids: [11, 10, 9, 8, 7, 6, 5, 4, 3, 2], total: 21, nextPage: 3 });
  assert.deepEqual(await getPage("?page=3"), { ids: [1], total: 21, nextPage: null });
  assert.deepEqual(await getPage("?page=4"), { ids: [], total: 21, nextPage: null });
});

test("a full last page has no next page", async () => {
  assert.deepEqual(await getPage(), { ids: [], total: 0, nextPage: null });
  await addOrders(20);
  const last = await getPage("?page=2");
  assert.equal(last.ids.length, 10);
  assert.equal(last.nextPage, null);
});

test("bad page numbers are rejected", async () => {
  for (const query of ["?page=0", "?page=-1", "?page=1.5", "?page=abc", "?page=", "?page=1&page=2", "?page=99999999999999999999"]) {
    assert.equal((await fetch(url + query)).status, 400, query);
  }
});

test("workers claim the oldest waiting job, each job once", async () => {
  const productId = await addProduct(5);
  for (let i = 0; i < 5; i++) await post({ productId, quantity: 1 });

  assert.deepEqual(await claimJob(db), { id: 1, type: "send_receipt", orderId: 1, status: "running" });
  const { rows } = await db.query("SELECT id FROM jobs WHERE status = 'running' AND started_at IS NOT NULL");
  assert.deepEqual(rows, [{ id: 1 }]);

  const claimed = await Promise.all(Array.from({ length: 6 }, () => claimJob(db)));
  const ids = claimed.filter((job) => job !== null).map((job) => job.id);
  assert.deepEqual(ids.sort(), [2, 3, 4, 5]);
  assert.equal(await claimJob(db), null);
});
