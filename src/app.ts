// Nine bugs, each beside its fix. Every function is app code: it gets a Db and never knows which database is behind it.
import type { Db } from './db.ts';

type Pair<A extends unknown[], R> = {
  buggy: (db: Db, ...args: A) => Promise<R>;
  fixed: (db: Db, ...args: A) => Promise<R>;
};

// #region checkout
/** Two checkouts can both read 1 before either one writes. */
export const checkout: Pair<[productId: number], 'sold' | 'sold out'> = {
  buggy: (db, productId) =>
    db.transaction(async (tx) => {
      const { rows } = await tx.query<{ stock: number }>(
        'select stock from products where id = $1',
        [productId],
      );
      if (rows[0].stock < 1) return 'sold out';
      await tx.query('update products set stock = stock - 1 where id = $1', [productId]);
      return 'sold';
    }),
  fixed: (db, productId) =>
    db.transaction(async (tx) => {
      const { rows } = await tx.query(
        'update products set stock = stock - 1 where id = $1 and stock >= 1 returning id',
        [productId],
      );
      return rows.length ? 'sold' : 'sold out';
    }),
};
// #endregion

/** The same read and write with no transaction around them. */
export const checkoutNoTransaction: Pair<[productId: number], 'sold' | 'sold out'> = {
  async buggy(db, productId) {
    const { rows } = await db.query<{ stock: number }>('select stock from products where id = $1', [
      productId,
    ]);
    if (rows[0].stock < 1) return 'sold out';
    await db.query('update products set stock = stock - 1 where id = $1', [productId]);
    return 'sold';
  },
  fixed: checkout.fixed,
};

const claimSql = (lock: string) => `
  update jobs set status = 'running'
  where id = (select id from jobs where status = 'waiting' order by id limit 1 ${lock})
  returning id`;

/** Two workers pick the same job unless the picker locks the row and skips locked ones. */
export const claimJob: Pair<[], number | null> = {
  buggy: async (db) => (await db.query<{ id: number }>(claimSql(''))).rows[0]?.id ?? null,
  fixed: async (db) =>
    (await db.query<{ id: number }>(claimSql('for update skip locked'))).rows[0]?.id ?? null,
};

const move = async (db: Db, steps: [account: number, delta: number][]) => {
  await db.transaction(async (tx) => {
    for (const [account, delta] of steps)
      await tx.query('update accounts set balance = balance + $2 where id = $1', [account, delta]);
  });
};

/** A transfer from 1 to 2 and one from 2 to 1 lock the same rows in opposite orders. */
export const transfer: Pair<[from: number, to: number], void> = {
  buggy: (db, from, to) =>
    move(db, [
      [from, -10],
      [to, 10],
    ]),
  fixed: (db, from, to) => {
    const steps: [number, number][] = [
      [from, -10],
      [to, 10],
    ];
    return move(
      db,
      steps.sort((a, b) => a[0] - b[0]),
    );
  },
};

const report = (sql: string) => (db: Db) =>
  db.transaction(async (tx) => {
    await tx.query("set local statement_timeout = '200ms'");
    return (await tx.query(sql)).rows.length;
  });

/** The app allows itself 200 ms per statement. This report needs far longer. */
export const runningTotals: Pair<[], number> = {
  buggy: report(
    'select id, (select sum(b.quantity) from orders b where b.id + 0 <= a.id) as total from orders a',
  ),
  fixed: report('select id, sum(quantity) over (order by id) as total from orders'),
};

/** ON CONFLICT DO SELECT is new in Postgres 19. */
export const findOrCreateCustomer: Pair<[email: string], number> = {
  buggy: async (db, email) =>
    (
      await db.query<{ id: number }>(
        'insert into customers (email) values ($1) on conflict (email) do select returning id',
        [email],
      )
    ).rows[0].id,
  fixed: async (db, email) =>
    (
      await db.query<{ id: number }>(
        `insert into customers (email) values ($1)
         on conflict (email) do update set email = excluded.email returning id`,
        [email],
      )
    ).rows[0].id,
};

/** The page after a name. JavaScript compares "apple" > "Banana" by code point, the database may not. */
export const namesAfter: Pair<[cursor: string], string[]> = {
  buggy: async (db, cursor) =>
    (await db.query<{ name: string }>('select name from customers order by name')).rows
      .map((r) => r.name)
      .filter((name) => name > cursor),
  fixed: async (db, cursor) =>
    (
      await db.query<{ name: string }>('select name from customers where name > $1 order by name', [
        cursor,
      ])
    ).rows.map((r) => r.name),
};

/** sum() of an int column is a bigint, which pg returns as a string. */
export const pointsWithBonus: Pair<[customerId: number], number> = {
  buggy: async (db, customerId) => {
    const { rows } = await db.query<{ total: number }>(
      'select sum(amount) as total from points where customer_id = $1',
      [customerId],
    );
    return rows[0].total + 5;
  },
  fixed: async (db, customerId) => {
    const { rows } = await db.query<{ total: number }>(
      'select sum(amount)::int as total from points where customer_id = $1',
      [customerId],
    );
    return rows[0].total + 5;
  },
};

/** The log line goes through db, not tx, so a rollback doesn't undo it. */
export const refuseOrder: Pair<[], void> = {
  buggy: (db) =>
    db.transaction(async () => {
      await db.query("insert into audit_log (message) values ('order placed')");
      throw new Error('card declined');
    }),
  fixed: (db) =>
    db.transaction(async (tx) => {
      await tx.query("insert into audit_log (message) values ('order placed')");
      throw new Error('card declined');
    }),
};
