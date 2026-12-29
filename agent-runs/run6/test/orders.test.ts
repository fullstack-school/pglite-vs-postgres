import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { createApp } from "../src/app.ts";
import { claimJob } from "../src/worker.ts";

const db = new PGlite();
let server: Server;
let url: string;

before(async () => {
  await db.exec(await readFile(new URL("../schema.sql", import.meta.url), "utf8"));
  server = createApp(db).listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  url = `http://localhost:${(server.address() as AddressInfo).port}/orders`;
});

after(async () => {
  server.closeAllConnections();
  server.close();
  await db.close();
});

beforeEach(async () => {
  await db.exec("truncate products, orders, jobs restart identity");
});

const addProduct = (stock: number) => db.query("insert into products (name, stock) values ('Mug', $1)", [stock]);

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

async function state() {
  const { rows } = await db.query(`select
    (select stock from products where id = 1) as stock,
    (select count(*)::int from orders) as orders,
    (select count(*)::int from jobs) as jobs`);
  return rows[0];
}

test("placing an order takes the stock and queues a receipt job", async () => {
  await addProduct(5);
  const res = await post({ productId: 1, quantity: 3 });
  assert.equal(res.status, 201);
  const { createdAt, ...order } = (await res.json()) as any;
  assert.deepEqual(order, { id: 1, productId: 1, quantity: 3 });
  assert.ok(!Number.isNaN(Date.parse(createdAt)));
  assert.deepEqual(await state(), { stock: 2, orders: 1, jobs: 1 });
  assert.deepEqual(await claimJob(db), { id: 1, kind: "send receipt", orderId: 1, status: "running" });
});

test("an order can take the last of the stock, and the next gets 409", async () => {
  await addProduct(2);
  assert.equal((await post({ productId: 1, quantity: 3 })).status, 409);
  assert.deepEqual(await state(), { stock: 2, orders: 0, jobs: 0 });
  assert.equal((await post({ productId: 1, quantity: 2 })).status, 201);
  assert.equal((await post({ productId: 1, quantity: 1 })).status, 409);
  assert.deepEqual(await state(), { stock: 0, orders: 1, jobs: 1 });
});

test("many simultaneous orders never oversell", async () => {
  await addProduct(10);
  const responses = await Promise.all(Array.from({ length: 40 }, () => post({ productId: 1, quantity: 1 })));
  const count = (status: number) => responses.filter((res) => res.status === status).length;
  assert.equal(count(201), 10);
  assert.equal(count(409), 30);
  assert.deepEqual(await state(), { stock: 0, orders: 10, jobs: 10 });
});

test("if the job cannot be queued, the order and stock change are undone", async (t) => {
  t.mock.method(console, "error", () => {});
  await addProduct(5);
  await db.exec("alter table jobs add constraint reject_all check (false)");
  try {
    assert.equal((await post({ productId: 1, quantity: 1 })).status, 500);
  } finally {
    await db.exec("alter table jobs drop constraint reject_all");
  }
  assert.deepEqual(await state(), { stock: 5, orders: 0, jobs: 0 });
});

test("bad orders are rejected", async () => {
  await addProduct(5);
  const bad = [
    {},
    { productId: 1 },
    { productId: 1, quantity: 0 },
    { productId: 1, quantity: -1 },
    { productId: 1, quantity: 1.5 },
    { productId: 1, quantity: "1" },
    { productId: 1, quantity: 2 ** 31 },
    "{not json",
  ];
  for (const body of bad) assert.equal((await post(body)).status, 400, JSON.stringify(body));
  assert.equal((await post({ productId: 99, quantity: 1 })).status, 404);
  assert.deepEqual(await state(), { stock: 5, orders: 0, jobs: 0 });
});

test("orders are listed ten per page, newest first", async () => {
  await addProduct(100);
  assert.deepEqual(await getPage(), { orders: [], total: 0, nextPage: null });

  const addOrders = (n: number) =>
    db.query("insert into orders (product_id, quantity) select 1, 1 from generate_series(1, $1::int)", [n]);
  const ids = (page: any) => page.orders.map((order: any) => order.id);

  await addOrders(20);
  const lastFullPage = await getPage("?page=2");
  assert.deepEqual(ids(lastFullPage), [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  assert.equal(lastFullPage.nextPage, null);

  await addOrders(1);
  const first = await getPage();
  assert.deepEqual(ids(first), [21, 20, 19, 18, 17, 16, 15, 14, 13, 12]);
  assert.deepEqual(Object.keys(first.orders[0]).sort(), ["createdAt", "id", "productId", "quantity"]);
  assert.equal(first.total, 21);
  assert.equal(first.nextPage, 2);
  assert.equal((await getPage("?page=2")).nextPage, 3);
  const last = await getPage("?page=3");
  assert.deepEqual(ids(last), [1]);
  assert.equal(last.nextPage, null);
  assert.deepEqual(await getPage("?page=4"), { orders: [], total: 21, nextPage: null });
});

test("bad page numbers are rejected", async () => {
  for (const page of ["0", "-1", "1.5", "abc", "", "99999999999"]) {
    assert.equal((await fetch(`${url}?page=${page}`)).status, 400, page);
  }
});

test("workers claim the oldest waiting job, each job once", async () => {
  await addProduct(5);
  for (let i = 0; i < 5; i++) await post({ productId: 1, quantity: 1 });

  assert.equal((await claimJob(db))?.orderId, 1);
  assert.equal((await claimJob(db))?.orderId, 2);

  const claims = await Promise.all(Array.from({ length: 6 }, () => claimJob(db)));
  const orderIds = claims.filter((job) => job !== null).map((job) => job.orderId);
  assert.deepEqual(orderIds.sort(), [3, 4, 5]);
  assert.equal(await claimJob(db), null);
});
