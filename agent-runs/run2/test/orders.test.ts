import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../src/app.ts';
import { claimJob } from '../src/jobs.ts';

let db: PGlite;
let server: Server;
let url: string;

before(async () => {
  db = new PGlite();
  await db.exec(await readFile(new URL('../schema.sql', import.meta.url), 'utf8'));
  server = createApp(db).listen(0);
  await once(server, 'listening');
  url = `http://localhost:${(server.address() as AddressInfo).port}/orders`;
});

after(async () => {
  server?.close();
  await db?.close();
});

beforeEach(async () => {
  await db.exec('TRUNCATE products, orders, jobs RESTART IDENTITY');
});

async function addProduct(stock: number): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO products (name, stock) VALUES ('Widget', $1) RETURNING id`, [stock]);
  return rows[0].id;
}

function post(body: unknown) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

async function get(query = ''): Promise<any> {
  const res = await fetch(url + query);
  assert.equal(res.status, 200);
  return res.json();
}

async function state() {
  const { rows } = await db.query(
    `SELECT (SELECT sum(stock)::int FROM products) AS stock,
            (SELECT count(*)::int FROM orders) AS orders,
            (SELECT count(*)::int FROM jobs) AS jobs`);
  return rows[0];
}

test('placing an order takes the stock and queues a receipt job', async () => {
  const productId = await addProduct(5);
  const res = await post({ productId, quantity: 3 });
  assert.equal(res.status, 201);
  const order: any = await res.json();
  assert.equal(order.productId, productId);
  assert.equal(order.quantity, 3);
  assert.ok(!Number.isNaN(Date.parse(order.createdAt)));
  assert.deepEqual(await state(), { stock: 2, orders: 1, jobs: 1 });
  const { rows } = await db.query('SELECT kind, order_id, status FROM jobs');
  assert.deepEqual(rows, [{ kind: 'send_receipt', order_id: order.id, status: 'waiting' }]);
});

test('an order can take exactly the last of the stock', async () => {
  const productId = await addProduct(3);
  assert.equal((await post({ productId, quantity: 3 })).status, 201);
  assert.equal((await post({ productId, quantity: 1 })).status, 409);
});

test('409 when stock is short, and nothing is written', async () => {
  const productId = await addProduct(2);
  assert.equal((await post({ productId, quantity: 3 })).status, 409);
  assert.deepEqual(await state(), { stock: 2, orders: 0, jobs: 0 });
});

test('a burst of requests never oversells', async () => {
  const productId = await addProduct(10);
  const responses = await Promise.all(
    Array.from({ length: 40 }, () => post({ productId, quantity: 1 })));
  const statuses = responses.map((r) => r.status);
  assert.equal(statuses.filter((s) => s === 201).length, 10);
  assert.equal(statuses.filter((s) => s === 409).length, 30);
  assert.deepEqual(await state(), { stock: 0, orders: 10, jobs: 10 });
});

test('if the job cannot be queued, the order and stock change roll back', async (t) => {
  const productId = await addProduct(5);
  t.mock.method(console, 'error', () => {});
  await db.exec(`ALTER TABLE jobs ADD CONSTRAINT no_jobs CHECK (false)`);
  try {
    assert.equal((await post({ productId, quantity: 1 })).status, 500);
  } finally {
    await db.exec('ALTER TABLE jobs DROP CONSTRAINT no_jobs');
  }
  assert.deepEqual(await state(), { stock: 5, orders: 0, jobs: 0 });
});

test('404 for an unknown product', async () => {
  assert.equal((await post({ productId: 999, quantity: 1 })).status, 404);
});

test('400 for invalid order input', async () => {
  const productId = await addProduct(5);
  const bad = [
    {}, { productId }, { quantity: 1 }, { productId, quantity: 0 }, { productId, quantity: -1 },
    { productId, quantity: 1.5 }, { productId, quantity: '1' }, { productId, quantity: 2 ** 31 },
    '{not json',
  ];
  for (const body of bad) {
    const res = await post(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(typeof (await res.json() as any).error, 'string');
  }
  assert.equal((await fetch(url, { method: 'POST' })).status, 400);
  assert.deepEqual(await state(), { stock: 5, orders: 0, jobs: 0 });
});

test('orders are paged ten at a time, newest first', async () => {
  const productId = await addProduct(100);
  for (let i = 0; i < 25; i++) await post({ productId, quantity: 1 });
  const ids = (page: any) => page.orders.map((o: any) => o.id);
  const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i);

  const first = await get();
  assert.deepEqual(ids(first), range(25, 16));
  assert.equal(first.total, 25);
  assert.equal(first.nextPage, 2);
  assert.deepEqual(Object.keys(first.orders[0]).sort(), ['createdAt', 'id', 'productId', 'quantity']);
  assert.deepEqual(await get('?page=1'), first);

  const second = await get('?page=2');
  assert.deepEqual(ids(second), range(15, 6));
  assert.equal(second.nextPage, 3);

  const last = await get('?page=3');
  assert.deepEqual(ids(last), range(5, 1));
  assert.equal(last.nextPage, null);

  assert.deepEqual(await get('?page=4'), { orders: [], total: 25, nextPage: null });
});

test('a full last page has no next page', async () => {
  const productId = await addProduct(10);
  for (let i = 0; i < 10; i++) await post({ productId, quantity: 1 });
  const page = await get('?page=1');
  assert.equal(page.orders.length, 10);
  assert.equal(page.nextPage, null);
});

test('no orders gives an empty page', async () => {
  assert.deepEqual(await get(), { orders: [], total: 0, nextPage: null });
});

test('400 for an invalid page', async () => {
  for (const page of ['0', '-1', '1.5', 'abc', '', '99999999999999999999', '1&page=2']) {
    assert.equal((await fetch(`${url}?page=${page}`)).status, 400, page);
  }
});

test('workers claim the oldest waiting job first and mark it running', async () => {
  const productId = await addProduct(5);
  await post({ productId, quantity: 1 });
  await post({ productId, quantity: 1 });

  assert.deepEqual(await claimJob(db), { id: 1, kind: 'send_receipt', orderId: 1 });
  const { rows } = await db.query(
    'SELECT status, started_at IS NOT NULL AS started FROM jobs ORDER BY id');
  assert.deepEqual(rows, [
    { status: 'running', started: true },
    { status: 'waiting', started: false },
  ]);
  assert.equal((await claimJob(db))?.id, 2);
  assert.equal(await claimJob(db), null);
});

test('a burst of claims never hands out the same job twice', async () => {
  const productId = await addProduct(10);
  for (let i = 0; i < 10; i++) await post({ productId, quantity: 1 });
  const jobs = await Promise.all(Array.from({ length: 15 }, () => claimJob(db)));
  const ids = jobs.filter((j) => j !== null).map((j) => j.id);
  assert.equal(ids.length, 10);
  assert.equal(new Set(ids).size, 10);
});
