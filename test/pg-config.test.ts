import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createPgConfig } from '@electric-sql/pglite/node-postgres';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import pg from 'pg';
import { PGlite as PGlite18 } from 'pglite-18';
import { createPgConfig as createPgConfig18 } from 'pglite-18/node-postgres';

/**
 * pool.query() replaces its client after an error, so the second query runs on a new one.
 * A duplicate key through a parameterised insert, then a plain query.
 */
async function queryAfterError(db: Pick<pg.Client, 'query'>) {
  await db.query('create table t (id int primary key)');
  await db.query('insert into t values (1)');
  await assert.rejects(db.query('insert into t values ($1)', [1]), { code: '23505' });
  return db.query('select count(*)::int as n from t');
}

for (const [version, config] of [
  ['0.6.4', async () => createPgConfig(await PGlite.create())],
  ['0.5.17', async () => createPgConfig18(await PGlite18.create())],
] as const) {
  test(`PGlite ${version}, createPgConfig(): a pool loses the query after a failed one`, async () => {
    const pool = new pg.Pool({ ...(await config()), max: 1 });
    pool.on('error', () => {});
    await assert.rejects(queryAfterError(pool));
  });
  test(`PGlite ${version}, createPgConfig(): a single client keeps working`, async () => {
    const client = new pg.Client(await config());
    await client.connect();
    assert.deepEqual((await queryAfterError(client)).rows, [{ n: 1 }]);
  });
}

test('pglite-socket: a pool keeps working', async () => {
  const lite = await PGlite.create();
  const server = new PGLiteSocketServer({ db: lite, port: 54329, maxConnections: 2 });
  await server.start();
  const pool = new pg.Pool({ host: '127.0.0.1', port: 54329, user: 'postgres', max: 1 });
  assert.deepEqual((await queryAfterError(pool)).rows, [{ n: 1 }]);
  await pool.end();
  await server.stop();
  await lite.close();
});
