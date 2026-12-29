import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, mock, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../src/app.ts';
import { claimJob } from '../src/worker.ts';

const schema = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');

let db: PGlite;
let server: Server;
let url: string;

before(async () => {
  db = new PGlite();
  server = createApp(db).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/orders`;
});

beforeEach(async () => {
  await db.exec(`DROP SCHEMA public CASCADE; CREATE SCHEMA public; ${schema}`);
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await db.close();
});

async function addProduct(stock: number): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    "INSERT INTO products (name, stock) VALUES ('Widget', $1) RETURNING id", [stock]);
  return rows[0]!.id;
}

async function state() {
  const { rows } = await db.query(`SELECT
    (SELECT sum(stock)::int FROM products) AS stock,
    (SELECT count(*)::int FROM orders) AS orders,
    (SELECT count(*)::int FROM jobs) AS jobs`);
  return rows[0];
}

const postRaw = (body: string) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
const post = (productId: unknown, quantity: unknown) =>
  postRaw(JSON.stringify({ productId, quantity }));
const get = async (query = '') => (await fetch(url + query)).json() as Promise<any>;

test('placing an order takes stock and queues a receipt job', async () => {
  const productId = await addProduct(5);
  const res = await post(productId, 2);
  assert.equal(res.status, 201);
  const order = await res.json() as any;
  assert.equal(order.productId, productId);
  assert.equal(order.quantity, 2);
  assert.ok(!Number.isNaN(Date.parse(order.createdAt)));
  assert.deepEqual(await state(), { stock: 3, orders: 1, jobs: 1 });
  const { rows } = await db.query('SELECT type, order_id, status FROM jobs');
  assert.deepEqual(rows, [{ type: 'send_receipt', order_id: order.id, status: 'waiting' }]);
});

test('the last units can be sold, then 409 with nothing written', async () => {
  const productId = await addProduct(3);
  assert.equal((await post(productId, 4)).status, 409);
  assert.deepEqual(await state(), { stock: 3, orders: 0, jobs: 0 });
  assert.equal((await post(productId, 3)).status, 201);
  assert.equal((await post(productId, 1)).status, 409);
  assert.deepEqual(await state(), { stock: 0, orders: 1, jobs: 1 });
});

test('a burst of requests never oversells', async () => {
  const productId = await addProduct(10);
  const responses = await Promise.all(Array.from({ length: 40 }, () => post(productId, 1)));
  assert.equal(responses.filter((r) => r.status === 201).length, 10);
  assert.equal(responses.filter((r) => r.status === 409).length, 30);
  assert.deepEqual(await state(), { stock: 0, orders: 10, jobs: 10 });
});

test('if the job cannot be queued, the order and stock change roll back', async (t) => {
  const productId = await addProduct(5);
  await db.exec('ALTER TABLE jobs ADD CONSTRAINT fail CHECK (false)');
  const log = mock.method(console, 'error', () => {});
  t.after(() => log.mock.restore());
  assert.equal((await post(productId, 1)).status, 500);
  assert.deepEqual(await state(), { stock: 5, orders: 0, jobs: 0 });
});

test('invalid orders get 400 and unknown products 404', async () => {
  const productId = await addProduct(5);
  for (const quantity of [0, -1, 1.5, '1', null, undefined, 2 ** 31]) {
    assert.equal((await post(productId, quantity)).status, 400, `quantity ${quantity}`);
  }
  assert.equal((await post('1', 1)).status, 400);
  assert.equal((await postRaw('{oops')).status, 400);
  assert.equal((await fetch(url, { method: 'POST' })).status, 400);
  assert.equal((await post(productId + 1, 1)).status, 404);
  assert.deepEqual(await state(), { stock: 5, orders: 0, jobs: 0 });
});

test('orders are listed ten per page, newest first', async () => {
  const productId = await addProduct(100);
  const ids: number[] = [];
  for (let i = 0; i < 20; i++) ids.unshift((await (await post(productId, 1)).json() as any).id);

  // An exactly full last page has no next page.
  assert.equal((await get('?page=2')).nextPage, null);

  ids.unshift((await (await post(productId, 1)).json() as any).id);
  const pages = [await get(), await get('?page=2'), await get('?page=3')];
  assert.deepEqual(pages.map((p) => p.orders.map((o: any) => o.id)),
    [ids.slice(0, 10), ids.slice(10, 20), ids.slice(20)]);
  assert.deepEqual(pages.map((p) => p.total), [21, 21, 21]);
  assert.deepEqual(pages.map((p) => p.nextPage), [2, 3, null]);
  assert.deepEqual(Object.keys(pages[0].orders[0]).sort(),
    ['createdAt', 'id', 'productId', 'quantity']);

  assert.deepEqual(await get('?page=4'), { orders: [], total: 21, nextPage: null });
});

test('an empty list and invalid page numbers', async () => {
  assert.deepEqual(await get(), { orders: [], total: 0, nextPage: null });
  for (const page of ['0', '-1', '1.5', 'abc', '', '99999999999999999999', '1&page=2']) {
    assert.equal((await fetch(`${url}?page=${page}`)).status, 400, `page=${page}`);
  }
});

test('workers claim each job once, oldest first', async () => {
  const productId = await addProduct(5);
  for (let i = 0; i < 5; i++) await post(productId, 1);

  const first = await claimJob(db);
  assert.equal(first?.status, 'running');
  assert.equal(first?.type, 'send_receipt');
  const { rows } = await db.query<{ id: number }>("SELECT id FROM jobs WHERE status = 'running'");
  assert.deepEqual(rows, [{ id: first!.id }]);

  const rest = await Promise.all(Array.from({ length: 6 }, () => claimJob(db)));
  const claimed = [first, ...rest].filter((job) => job !== null).map((job) => job.id);
  const all = await db.query<{ id: number }>('SELECT id FROM jobs ORDER BY id');
  assert.deepEqual(claimed, all.rows.map((r) => r.id));
  assert.equal(rest.filter((job) => job === null).length, 2);
});
