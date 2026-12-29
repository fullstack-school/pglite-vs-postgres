import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agents } from '../src/agents.ts';

test("the agents' PGlite suites pass with a lock missing, and Postgres fails them", async () => {
  const results = await agents(1);
  for (const r of results) assert.deepEqual(r.pglite.tests, [], `${r.run}, ${r.mutation}, PGlite`);
  // Run 1 expects simultaneous claims in id order, so on Postgres it fails even as written.
  const asWritten = results.filter((r) => r.mutation === 'as written' && r.postgres.failed);
  assert.ok(asWritten.every((r) => r.run === 'run1'));
  // These are plain bursts, so a round can miss: ask for most of them.
  const claims = results.filter((r) => r.mutation === 'job claim' && r.postgres.failed);
  assert.ok(claims.length >= 5, `${claims.length} of 6 job claim bugs caught`);
});
