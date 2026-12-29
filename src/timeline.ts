// npm run timeline: when two checkouts of the last item wait and run, on PGlite and on Postgres.
// Each one does 20 ms of app work between reading the stock and writing it.
import { setTimeout as sleep } from 'node:timers/promises';
import { checkout } from './app.ts';
import type { Db } from './db.ts';
import { pglite, postgres, startServer, type Target } from './targets.ts';

async function record(target: Target) {
  await target.reset();
  await target.db.query('insert into products values (1, 1)');
  const started = performance.now();
  const now = () => Math.round((performance.now() - started) * 10) / 10;
  const buy = async (label: string) => {
    const start = now();
    let run = 0;
    const slow: Db = {
      query: target.db.query,
      transaction: (fn) =>
        target.db.transaction((tx) => {
          run = now();
          return fn({
            async query(sql, params) {
              const result = await tx.query(sql, params);
              if (sql.startsWith('select')) await sleep(20);
              return result as never;
            },
          });
        }),
    };
    const outcome = await checkout.buggy(slow, 1);
    return { label, start, run, end: now(), outcome };
  };
  return Promise.all([buy('checkout 1'), buy('checkout 2')]);
}

const lite = await pglite();
const server = await startServer();
const real = await postgres(server);
console.log(JSON.stringify({ PGlite: await record(lite), Postgres: await record(real) }, null, 2));
await lite.close();
await real.close();
await server.stop();
