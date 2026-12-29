// npm run races: how often does a race test catch the oversell bug on a real Postgres?
import pg from 'pg';
import { checkout } from './app.ts';
import { fromPool } from './db.ts';
import { raceBehind } from './race.ts';
import { postgres, startServer } from './targets.ts';

const ROUNDS = Number(process.env.ROUNDS ?? 100);

const server = await startServer();
const target = await postgres(server);
const admin = target.admin as pg.Pool;
await target.reset();
await admin.query('insert into products values (1, 1)');

/** Runs ROUNDS rounds of one item and n buyers, and counts the rounds that sold it more than once. */
async function caught(n: number, how: 'new pool' | 'warm pool' | 'behind a lock') {
  let rounds = 0;
  const open = () => new pg.Pool({ ...admin.options, max: n });
  const fill = (pool: pg.Pool) =>
    Promise.all(Array.from({ length: n }, () => pool.query('select pg_sleep(0.02)')));
  let pool = open();
  if (how === 'warm pool') await fill(pool);
  for (let round = 0; round < ROUNDS; round++) {
    await admin.query('update products set stock = 1');
    if (how !== 'warm pool') {
      await pool.end();
      pool = open();
    }
    const db = fromPool(pool);
    const calls = Array.from({ length: n }, () => () => checkout.buggy(db, 1));
    const results =
      how === 'behind a lock'
        ? await raceBehind(admin, 'select 1 from products where id = 1 for update', calls)
        : await Promise.all(calls.map((call) => call()));
    if (results.filter((r) => r === 'sold').length > 1) rounds++;
  }
  await pool.end();
  return rounds;
}

console.log(`Postgres ${target.version}, ${ROUNDS} rounds each`);
for (const [n, how] of [
  [2, 'new pool'],
  [10, 'new pool'],
  [2, 'warm pool'],
  [10, 'warm pool'],
  [2, 'behind a lock'],
] as const)
  console.log(`${`${n} buyers, ${how}`.padEnd(26)} caught in ${await caught(n, how)}`);

await target.close();
await server.stop();
