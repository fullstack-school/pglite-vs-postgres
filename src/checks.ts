// One test per bug. Each runs unchanged on every database, against the buggy function or the fixed one.
import assert from 'node:assert/strict';
import * as app from './app.ts';
import { raceBehind } from './race.ts';
import type { Target } from './targets.ts';

export type Which = 'buggy' | 'fixed';
export interface Check {
  id: string;
  bug: string;
  run(target: Target, which: Which): Promise<void>;
}

const race = <T>({ admin }: Target, lockSql: string, calls: (() => Promise<T>)[]) =>
  admin ? raceBehind(admin, lockSql, calls) : Promise.all(calls.map((call) => call()));

const oversell = (checkout: typeof app.checkout) => async (target: Target, which: Which) => {
  const { db } = target;
  await db.query('insert into products values (1, 1)');
  const buy = () => checkout[which](db, 1);
  const results = await race(target, 'select 1 from products for update', [buy, buy]);
  assert.deepEqual(results.sort(), ['sold', 'sold out']);
};

export const checks: Check[] = [
  {
    id: 'oversell',
    bug: 'Checkout reads the stock, then writes it, in a transaction',
    run: oversell(app.checkout),
  },
  {
    id: 'claim',
    bug: 'Two workers claim a job with no SKIP LOCKED',
    async run(target, which) {
      const { db } = target;
      await db.query('insert into jobs select from generate_series(1, 3)');
      const claim = () => app.claimJob[which](db);
      const ids = await race(target, 'select 1 from jobs where id = 1 for update', [claim, claim]);
      assert.notEqual(ids[0], ids[1]);
    },
  },
  {
    id: 'deadlock',
    bug: 'Two transfers lock the same rows in opposite orders',
    async run(target, which) {
      const { db } = target;
      await db.query('insert into accounts values (1, 100), (2, 100)');
      await race(target, 'select 1 from accounts where id = 1 for update', [
        () => app.transfer[which](db, 1, 2),
        () => app.transfer[which](db, 2, 1),
      ]);
    },
  },
  {
    id: 'timeout',
    bug: "A report runs past the app's own statement_timeout",
    async run({ db }, which) {
      await db.query(
        'insert into orders (product_id, quantity) select 1, 1 from generate_series(1, 4000)',
      );
      assert.equal(await app.runningTotals[which](db), 4000);
    },
  },
  {
    id: 'version',
    bug: 'SQL that only Postgres 19 accepts, deployed to 18',
    async run({ db }, which) {
      const id = await app.findOrCreateCustomer[which](db, 'ada@example.com');
      assert.equal(await app.findOrCreateCustomer[which](db, 'ada@example.com'), id);
    },
  },
  {
    id: 'sort',
    bug: 'Paging compares names in JavaScript, sorted by the database',
    async run({ db }, which) {
      await db.query(
        "insert into customers (email, name) values ('a', 'apple'), ('b', 'Banana'), ('c', 'cherry')",
      );
      const { rows } = await db.query<{ name: string }>(
        'select name from customers order by name limit 1',
      );
      const rest = await app.namesAfter[which](db, rows[0].name);
      assert.equal(rest.length, 2, `the second page has ${rest.length} of 2 names`);
    },
  },
  {
    id: 'types',
    bug: 'Adds a number to a bigint sum',
    async run({ db }, which) {
      await db.query('insert into points values (1, 100), (1, 20)');
      assert.equal(await app.pointsWithBonus[which](db, 1), 125);
    },
  },
  {
    id: 'outside',
    bug: "A write inside a transaction goes through the pool, so rollback doesn't undo it",
    async run({ db }, which) {
      await assert.rejects(app.refuseOrder[which](db), /card declined/);
      assert.deepEqual((await db.query('select message from audit_log')).rows, []);
    },
  },
  {
    id: 'no-transaction',
    bug: 'Checkout reads the stock, then writes it, with no transaction',
    run: oversell(app.checkoutNoTransaction),
  },
];

export type Outcome = 'passed' | 'failed' | 'hung';
export interface Result {
  outcome: Outcome;
  ms: number;
  error?: string;
}

/** Runs one check on an emptied database. One that is still running after 5 s has hung. */
export async function runCheck(target: Target, check: Check, which: Which): Promise<Result> {
  await target.reset();
  const started = performance.now();
  const ms = () => Math.round(performance.now() - started);
  let timer: NodeJS.Timeout | undefined;
  const hung = new Promise<'hung'>((resolve) => {
    timer = setTimeout(resolve, 5_000, 'hung');
  });
  try {
    const first = await Promise.race([check.run(target, which), hung]);
    return { outcome: first === 'hung' ? 'hung' : 'passed', ms: ms() };
  } catch (err) {
    const { code, message } = err as { code?: string; message: string };
    return { outcome: 'failed', ms: ms(), error: `${code ?? ''} ${message.split('\n')[0]}`.trim() };
  } finally {
    clearTimeout(timer);
  }
}
