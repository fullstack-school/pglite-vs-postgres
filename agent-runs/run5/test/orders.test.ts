import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../src/app.ts';
import { claimNextJob } from '../src/jobs.ts';

let db: PGlite;
let server: Server;
let url: string;

before(async () => {
  db = new PGlite();
  await db.exec(await readFile(new URL('../schema.sql', import.meta.url), 'utf8'));
  server = createApp(db).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  url = `http://localhost:${(server.address() as AddressInfo).port}/orders`;
});

after(async () => {
  server.closeAllConnections();
  server.close();
  await db.close();
});

beforeEach(() => db.exec('TRUNCATE products, orders, jobs RESTART IDENTITY'));

async function addProduct(stock: number): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    "INSERT INTO products (name, stock) VALUES ('Widget', $1) RETURNING id",
    [stock],
  );
  return rows[0].id;
}

async function post(body: unknown) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

async function get(query = '') {
  const res = await fetch(url + query);
  return { status: res.status, body: (await res.json()) as any };
}

async function state() {
  const { rows } = await db.query(
    `SELECT (SELECT sum(stock)::int FROM products) AS stock,
            (SELECT count(*)::int FROM orders) AS orders,
            (SELECT count(*)::int FROM jobs) AS jobs`,
  );
  return rows[0];
}

test('placing an order takes stock and queues a receipt job', async () => {
  const productId = await addProduct(5);
  const { status, body } = await post({ productId, quantity: 2 });

  assert.equal(status, 201);
  assert.ok(!Number.isNaN(Date.parse(body.createdAt)));
  assert.deepEqual(body, { id: 1, productId, quantity: 2, createdAt: body.createdAt });
  assert.deepEqual(await state(), { stock: 3, orders: 1, jobs: 1 });
  assert.deepEqual(await claimNextJob(db), { id: 1, type: 'send_receipt', orderId: 1, status: 'running' });
});

test('an order can take exactly the remaining stock, but no more', async () => {
  const productId = await addProduct(3);
  assert.equal((await post({ productId, quantity: 4 })).status, 409);
  assert.deepEqual(await state(), { stock: 3, orders: 0, jobs: 0 });
  assert.equal((await post({ productId, quantity: 3 })).status, 201);
  assert.equal((await post({ productId, quantity: 1 })).status, 409);
  assert.deepEqual(await state(), { stock: 0, orders: 1, jobs: 1 });
});

test('many requests at once never oversell', async () => {
  const productId = await addProduct(10);
  const results = await Promise.all(Array.from({ length: 40 }, () => post({ productId, quantity: 1 })));

  assert.equal(results.filter((r) => r.status === 201).length, 10);
  assert.equal(results.filter((r) => r.status === 409).length, 30);
  assert.deepEqual(await state(), { stock: 0, orders: 10, jobs: 10 });
});

test('if the job cannot be queued, the order and stock are rolled back', async (t) => {
  const productId = await addProduct(5);
  t.mock.method(console, 'error', () => {});
  await db.exec('ALTER TABLE jobs ADD CONSTRAINT reject_all CHECK (false)');
  try {
    assert.equal((await post({ productId, quantity: 1 })).status, 500);
  } finally {
    await db.exec('ALTER TABLE jobs DROP CONSTRAINT reject_all');
  }
  assert.deepEqual(await state(), { stock: 5, orders: 0, jobs: 0 });
});

test('rejects an unknown product and invalid bodies', async () => {
  const productId = await addProduct(5);
  assert.equal((await post({ productId: 999, quantity: 1 })).status, 404);
  for (const quantity of [0, -1, 1.5, '1', null, undefined, 2 ** 31]) {
    assert.equal((await post({ productId, quantity })).status, 400, `quantity ${quantity}`);
  }
  assert.equal((await post({ quantity: 1 })).status, 400);
  assert.equal((await post('{not json')).status, 400);
  assert.equal((await fetch(url, { method: 'POST' })).status, 400);
  assert.deepEqual(await state(), { stock: 5, orders: 0, jobs: 0 });
});

test('lists ten orders per page, newest first', async () => {
  const productId = await addProduct(100);
  for (let i = 0; i < 20; i++) await post({ productId, quantity: 1 });
  const ids = (page: any) => page.orders.map((o: any) => o.id);
  const range = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i);

  const first = (await get()).body;
  assert.deepEqual(ids(first), range(20, 11));
  assert.equal(first.total, 20);
  assert.equal(first.nextPage, 2);

  // Exactly full last page: there must be no page 3.
  const second = (await get('?page=2')).body;
  assert.deepEqual(ids(second), range(10, 1));
  assert.equal(second.nextPage, null);

  await post({ productId, quantity: 1 });
  assert.equal((await get('?page=2')).body.nextPage, 3);
  const third = (await get('?page=3')).body;
  assert.deepEqual(ids(third), [1]);
  assert.equal(third.total, 21);
  assert.equal(third.nextPage, null);
});

test('handles an empty list, pages past the end and invalid pages', async () => {
  const empty = { orders: [], total: 0, nextPage: null };
  assert.deepEqual((await get()).body, empty);
  assert.deepEqual((await get('?page=2147483647')).body, empty);
  for (const page of ['0', '-1', '1.5', 'abc', '', '99999999999']) {
    assert.equal((await get(`?page=${page}`)).status, 400, `page ${page}`);
  }
});

test('workers claim the oldest job first and never share one', async () => {
  const productId = await addProduct(10);
  for (let i = 0; i < 5; i++) await post({ productId, quantity: 1 });

  assert.equal((await claimNextJob(db))?.id, 1);
  const claimed = await Promise.all(Array.from({ length: 8 }, () => claimNextJob(db)));
  const ids = claimed.filter((job) => job !== null).map((job) => job.id);
  assert.deepEqual(ids.sort(), [2, 3, 4, 5]);
  assert.equal(await claimNextJob(db), null);
});
