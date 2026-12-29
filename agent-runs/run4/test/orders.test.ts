import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../src/app.ts";
import { claimNextJob } from "../src/jobs.ts";
import { placeOrder } from "../src/orders.ts";

const db = new PGlite();
let server: Server;
let url: string;

before(async () => {
  await db.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
  server = createApp(db).listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/orders`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

beforeEach(async () => {
  await db.exec("TRUNCATE products, orders, jobs RESTART IDENTITY");
});

async function addProduct(stock: number): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    "INSERT INTO products (name, stock) VALUES ('Widget', $1) RETURNING id",
    [stock],
  );
  return rows[0]!.id;
}

async function state() {
  const { rows } = await db.query<{ stock: number; orders: number; jobs: number }>(
    `SELECT (SELECT sum(stock) FROM products)::integer AS stock,
            (SELECT count(*) FROM orders)::integer AS orders,
            (SELECT count(*) FROM jobs)::integer AS jobs`,
  );
  return rows[0]!;
}

const post = (body: unknown) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

async function getPage(query = ""): Promise<any> {
  const res = await fetch(url + query);
  assert.equal(res.status, 200);
  return res.json();
}

test("places an order, takes the stock and queues a receipt", async () => {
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

test("sells the last unit, then answers 409 and changes nothing", async () => {
  const productId = await addProduct(3);
  assert.equal((await post({ productId, quantity: 4 })).status, 409);
  assert.deepEqual(await state(), { stock: 3, orders: 0, jobs: 0 });
  assert.equal((await post({ productId, quantity: 3 })).status, 201);
  assert.equal((await post({ productId, quantity: 1 })).status, 409);
  assert.deepEqual(await state(), { stock: 0, orders: 1, jobs: 1 });
});

test("never oversells when many requests arrive at once", async () => {
  const productId = await addProduct(10);
  const responses = await Promise.all(
    Array.from({ length: 40 }, () => post({ productId, quantity: 1 })),
  );
  const count = (status: number) => responses.filter((r) => r.status === status).length;
  assert.equal(count(201), 10);
  assert.equal(count(409), 30);
  assert.deepEqual(await state(), { stock: 0, orders: 10, jobs: 10 });
});

test("rolls back the order and the stock when the job cannot be queued", async () => {
  const productId = await addProduct(5);
  await db.exec("ALTER TABLE jobs ADD CONSTRAINT reject_all CHECK (false)");
  try {
    await assert.rejects(placeOrder(db, productId, 1), /reject_all/);
  } finally {
    await db.exec("ALTER TABLE jobs DROP CONSTRAINT reject_all");
  }
  assert.deepEqual(await state(), { stock: 5, orders: 0, jobs: 0 });
});

test("rejects bad input with 400 and unknown products with 404", async () => {
  const productId = await addProduct(5);
  const bad = [
    {},
    { productId },
    { productId, quantity: 0 },
    { productId, quantity: -1 },
    { productId, quantity: 1.5 },
    { productId, quantity: "1" },
    { productId, quantity: 2 ** 31 },
    "{not json",
  ];
  for (const body of bad) {
    assert.equal((await post(body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await fetch(url, { method: "POST" })).status, 400, "no body");
  assert.equal((await post({ productId: 999, quantity: 1 })).status, 404);
  assert.deepEqual(await state(), { stock: 5, orders: 0, jobs: 0 });
});

test("lists ten orders per page, newest first", async () => {
  const productId = await addProduct(100);
  for (let i = 0; i < 25; i++) await placeOrder(db, productId, 1);
  const ids = (page: any) => page.orders.map((o: any) => o.id);
  const range = (from: number, to: number) =>
    Array.from({ length: from - to + 1 }, (_, i) => from - i);

  const first = await getPage("?page=1");
  assert.deepEqual(ids(first), range(25, 16));
  assert.equal(first.total, 25);
  assert.equal(first.nextPage, 2);
  assert.deepEqual(Object.keys(first.orders[0]).sort(), ["createdAt", "id", "productId", "quantity"]);
  assert.deepEqual(await getPage(), first, "page defaults to 1");

  const second = await getPage("?page=2");
  assert.deepEqual(ids(second), range(15, 6));
  assert.equal(second.nextPage, 3);

  const last = await getPage("?page=3");
  assert.deepEqual(ids(last), range(5, 1));
  assert.equal(last.nextPage, null);

  assert.deepEqual(await getPage("?page=4"), { orders: [], total: 25, nextPage: null });
});

test("has no next page when the last page is exactly full, or there are no orders", async () => {
  assert.deepEqual(await getPage(), { orders: [], total: 0, nextPage: null });
  const productId = await addProduct(10);
  for (let i = 0; i < 10; i++) await placeOrder(db, productId, 1);
  const page = await getPage();
  assert.equal(page.orders.length, 10);
  assert.equal(page.nextPage, null);
});

test("rejects an invalid page", async () => {
  for (const page of ["0", "-1", "1.5", "abc", "", "99999999999999999999", "1&page=2"]) {
    assert.equal((await fetch(`${url}?page=${page}`)).status, 400, page);
  }
});

test("claims the oldest waiting job and marks it running", async () => {
  const productId = await addProduct(5);
  const first = await placeOrder(db, productId, 1);
  const second = await placeOrder(db, productId, 1);

  const job = await claimNextJob(db);
  assert.equal(job?.orderId, first.id);
  assert.equal(job?.type, "send_receipt");
  const { rows } = await db.query("SELECT order_id, status FROM jobs ORDER BY id");
  assert.deepEqual(rows, [
    { order_id: first.id, status: "running" },
    { order_id: second.id, status: "waiting" },
  ]);

  assert.equal((await claimNextJob(db))?.orderId, second.id);
  assert.equal(await claimNextJob(db), null);
});

test("never gives the same job to two workers", async () => {
  const productId = await addProduct(10);
  for (let i = 0; i < 10; i++) await placeOrder(db, productId, 1);
  const claims = await Promise.all(Array.from({ length: 15 }, () => claimNextJob(db)));
  const ids = claims.filter((job) => job !== null).map((job) => job.id);
  assert.equal(ids.length, 10);
  assert.equal(new Set(ids).size, 10);
});
