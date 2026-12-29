// npm run speed: milliseconds per test for an empty database, the schema and 20 queries.
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';
import { postgres, startServer } from './targets.ts';

type Query = (sql: string, params?: unknown[]) => Promise<unknown>;

async function twentyQueries(query: Query) {
  for (let i = 1; i <= 10; i++) await query('insert into products values ($1, 5)', [i]);
  for (let i = 1; i <= 10; i++) await query('select stock from products where id = $1', [i]);
}

async function median(runs: number, test: () => Promise<void>) {
  const times: number[] = [];
  for (let i = 0; i < runs; i++) {
    const started = performance.now();
    await test();
    times.push(performance.now() - started);
  }
  return times.sort((a, b) => a - b)[Math.floor(runs / 2)];
}

const server = await startServer();
const target = await postgres(server);
await target.reset();
const admin = target.admin as pg.Pool;
const schema = await readFile(`${import.meta.dirname}/../schema.sql`, 'utf8');
const base = await PGlite.create();
await base.exec(schema);

const results: Record<string, number> = {};
results['PGlite.create()'] = await median(12, async () => {
  const lite = await PGlite.create();
  await lite.exec(schema);
  await twentyQueries((sql, params) => lite.query(sql, params));
  await lite.close();
});
results['PGlite clone()'] = await median(25, async () => {
  const lite = (await base.clone()) as PGlite;
  await twentyQueries((sql, params) => lite.query(sql, params));
  await lite.close();
});
results['PGlite, tables emptied'] = await median(100, async () => {
  await base.exec('truncate products, orders, jobs, accounts, customers, points, audit_log');
  await twentyQueries((sql, params) => base.query(sql, params));
});
results['Postgres, tables emptied'] = await median(100, async () => {
  await admin.query('truncate products, orders, jobs, accounts, customers, points, audit_log');
  await twentyQueries((sql, params) => admin.query(sql, params));
});
const root = new pg.Client({ connectionString: server.url });
await root.connect();
await root.query('create database speed_template template template0');
const url = new URL(server.url);
url.pathname = 'speed_template';
const setup = new pg.Client({ connectionString: url.href });
await setup.connect();
await setup.query(schema);
await setup.end();
let copies = 0;
results['Postgres, database from a template'] = await median(40, async () => {
  const name = `speed_${++copies}`;
  await root.query(`create database ${name} template speed_template`);
  url.pathname = name;
  const client = new pg.Client({ connectionString: url.href });
  await client.connect();
  await twentyQueries((sql, params) => client.query(sql, params));
  await client.end();
  await root.query(`drop database ${name} with (force)`);
});
await root.query('drop database speed_template with (force)');
await root.end();

console.log(`Postgres ${target.version}, median ms per test`);
for (const [name, ms] of Object.entries(results))
  console.log(name.padEnd(36) + ms.toFixed(1).padStart(8));
await base.close();
await target.close();
await server.stop();
