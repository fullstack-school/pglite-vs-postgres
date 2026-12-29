import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Pool } from 'pg';
import { fromPool } from '../src/db.ts';

/** A stand-in for pg.Pool that records what the transaction wrapper does with its client. */
function fakePool(failOn?: string) {
  const log: string[] = [];
  const client = {
    async query(sql: string) {
      log.push(sql);
      if (sql === failOn) throw new Error(`${sql} failed`);
      return { rows: [] };
    },
    release: (err?: Error) => log.push(err ? 'discard' : 'release'),
  };
  return { log, db: fromPool({ connect: async () => client } as unknown as Pool) };
}

test('commits and releases the client', async () => {
  const { log, db } = fakePool();
  assert.equal(await db.transaction(async (tx) => { await tx.query('A'); return 1; }), 1);
  assert.deepEqual(log, ['BEGIN', 'A', 'COMMIT', 'release']);
});

test('rolls back, releases the client and rethrows', async () => {
  const { log, db } = fakePool('A');
  await assert.rejects(db.transaction((tx) => tx.query('A')), /A failed/);
  assert.deepEqual(log, ['BEGIN', 'A', 'ROLLBACK', 'release']);
});

test('discards the client if rollback fails', async () => {
  const { log, db } = fakePool('ROLLBACK');
  await assert.rejects(db.transaction(async () => { throw new Error('original'); }), /original/);
  assert.deepEqual(log, ['BEGIN', 'ROLLBACK', 'discard']);
});
