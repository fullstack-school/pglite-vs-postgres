# pglite-vs-postgres

[![ci](https://github.com/fullstack-school/pglite-vs-postgres/actions/workflows/ci.yml/badge.svg)](https://github.com/fullstack-school/pglite-vs-postgres/actions/workflows/ci.yml) [![Node 24.7+](https://img.shields.io/badge/node-24.7%2B-2f6f4f)](https://nodejs.org) [![Article](https://img.shields.io/badge/article-fullstack.school-2f6f4f)](https://fullstack.school/pglite-vs-postgres/) [![Open in Codespaces](https://img.shields.io/badge/open_in-Codespaces-24292f?logo=github&logoColor=white)](https://codespaces.new/fullstack-school/pglite-vs-postgres)

Nine planted bugs and one set of tests, run on PGlite, on PGlite set up like production, on pglite-socket and on Postgres 18.

<!-- run compare -->
```console
$ npm run -s matrix
                pglite    matched   socket    postgres
Postgres        19.0      18.7      19.0      18.7
oversell        missed    missed    missed    caught
claim           missed    missed    missed    caught
deadlock        missed    missed    missed    caught
timeout         missed    missed    missed    caught
version         missed    caught    missed    caught
sort            missed    caught    missed    caught
types           missed    caught    caught    caught
outside         hangs     hangs     hangs     caught
no-transaction  caught    caught    caught    caught
```

## What it shows

Measured on 29 December 2026; the recordings are in [`results/2026-12-29/`](results/2026-12-29). The article is [PGlite vs Postgres: which bugs your tests miss](https://fullstack.school/pglite-vs-postgres/).

- PGlite 0.6.4 lets 7 of the 9 bugs through. With the version, sort order and driver of production it lets 4 through: the three that need two transactions at once, and a `statement_timeout` that never fires.
- A plain race test on real Postgres caught the oversell in 80 to 95 of 100 rounds with a new pool. Behind a held row lock it was 100 of 100.
- Six suites Claude Code wrote for PGlite passed all 60 runs with a lock missing from the code. On Postgres one suite fails even as written, and the other five failed in 45 of 50.

## Run it

Needs Node 24.7 or later. Postgres 18.7 comes from the `embedded-postgres` package: no Docker.

```bash
git clone https://github.com/fullstack-school/pglite-vs-postgres.git && cd pglite-vs-postgres
npm install
npm test
```

`npm run races`, `npm run speed`, `npm run timeline` and `npm run agents` print the other numbers. Set `DATABASE_URL` to run them on your own server.

## Use it in your project

This makes a race test overlap every time. It needs a real Postgres:

<!-- include: src/race.ts#raceBehind -->
```ts
/**
 * Makes the calls overlap every time. Another connection holds the row they need, each call starts
 * once the one before it is waiting for a lock (or done), and then the row is let go.
 */
export async function raceBehind<T>(admin: pg.Pool, lockSql: string, calls: (() => Promise<T>)[]) {
  const holder = await admin.connect();
  try {
    await holder.query('begin');
    await holder.query(lockSql);
    const running: Promise<T>[] = [];
    let finished = 0;
    const done = () => {
      finished++;
    };
    for (const call of calls) {
      const result = call();
      result.then(done, done);
      running.push(result);
      const deadline = Date.now() + 5_000;
      while (finished + (await waitingForLock(admin)) < running.length) {
        if (Date.now() > deadline) throw new Error('a call never reached the lock');
      }
    }
    await holder.query('commit');
    return await Promise.all(running);
  } finally {
    await holder.query('rollback'); // does nothing after the commit
    holder.release();
  }
}

async function waitingForLock(admin: pg.Pool) {
  const { rows } = await admin.query(
    `select count(*)::int as n from pg_stat_activity
     where datname = current_database() and wait_event_type = 'Lock'`,
  );
  return rows[0].n as number;
}
```

And this is PGlite set up like a Postgres 18 in production:

<!-- include: src/targets.ts#matched -->
```ts
let template: { icu: Blob; loadDataDir: Blob } | undefined;

/** PGlite set up like production: Postgres 18, an en-US sort order, and the pg driver. */
export async function pgliteMatched(): Promise<Target> {
  if (!template) {
    const icu = await icuDataDir();
    const first = await PGlite18.create({ icuDataDir: icu });
    await first.exec(`create database app ${SORT}`);
    template = { icu, loadDataDir: await first.dumpDataDir('none') };
    await first.close();
  }
  const { icu, loadDataDir } = template;
  const lite = await PGlite18.create({ loadDataDir, icuDataDir: icu, database: 'app' });
  const served = await serve(lite, 1);
  return { name: 'matched', version: await versionOf(served.db), ...served };
}
```

## How it works

| File | What it does |
|---|---|
| [`src/app.ts`](src/app.ts) | The nine bugs, each beside its fix |
| [`src/checks.ts`](src/checks.ts) | One test per bug, the same for every database |
| [`src/targets.ts`](src/targets.ts) | Opens the four databases |
| [`src/race.ts`](src/race.ts) | Makes two calls overlap behind a held row lock |
| [`src/swap.ts`](src/swap.ts) | Gives a PGlite suite a real Postgres without an edit |
| [`src/agents.ts`](src/agents.ts), [`agent-runs/`](agent-runs) | Plants a bug in each agent's code and runs the agent's own tests |

## What the tests prove

- `test/matrix.test.ts`: every cell of the table above, and that the fixed code passes on all four databases.
- `test/pg-config.test.ts`: with `createPgConfig()`, a `pg.Pool` fails the query after a failed one, on PGlite 0.6.4 and 0.5.17. A single client and pglite-socket keep working.
- `test/agents.test.ts`: the agents' suites pass on PGlite with a lock missing, and fail on Postgres.

The `postgres` workflow runs them against the official Postgres 18.7 and 19.0 images. On 19 the `version` bug is no bug.

## Limits

- Nine bugs picked to show differences, not a sample of real ones: the counts say which kinds get through, not how often.
- `embedded-postgres` sorts by byte unless told otherwise, so the repo creates its databases with an en-US ICU locale. A `DATABASE_URL` server keeps its own.
- The agent runs are six samples from one model on one day, and their burst tests can pass by luck on Postgres.

MIT licence. Questions and corrections: [open an issue](https://github.com/fullstack-school/pglite-vs-postgres/issues).
