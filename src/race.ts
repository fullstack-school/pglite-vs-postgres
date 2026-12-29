import type pg from 'pg';

// #region raceBehind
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
// #endregion
