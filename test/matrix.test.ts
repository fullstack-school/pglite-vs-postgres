import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Outcome } from '../src/checks.ts';
import { matrix, type Name } from '../src/matrix.ts';

// passed = the database misses the bug.
const EXPECTED: Record<string, Record<Name, Outcome>> = {
  oversell: { pglite: 'passed', matched: 'passed', socket: 'passed', postgres: 'failed' },
  claim: { pglite: 'passed', matched: 'passed', socket: 'passed', postgres: 'failed' },
  deadlock: { pglite: 'passed', matched: 'passed', socket: 'passed', postgres: 'failed' },
  timeout: { pglite: 'passed', matched: 'passed', socket: 'passed', postgres: 'failed' },
  version: { pglite: 'passed', matched: 'failed', socket: 'passed', postgres: 'failed' },
  sort: { pglite: 'passed', matched: 'failed', socket: 'passed', postgres: 'failed' },
  types: { pglite: 'passed', matched: 'failed', socket: 'failed', postgres: 'failed' },
  outside: { pglite: 'hung', matched: 'hung', socket: 'hung', postgres: 'failed' },
  'no-transaction': { pglite: 'failed', matched: 'failed', socket: 'failed', postgres: 'failed' },
};

test('each database catches the bugs the README says it does', async () => {
  const result = await matrix('buggy');
  const expected = structuredClone(EXPECTED);
  // On a Postgres 19 server the new syntax is no bug.
  if (Number.parseInt(result.postgres.version, 10) >= 19) expected.version.postgres = 'passed';
  const got = Object.fromEntries(
    Object.keys(expected).map((id) => [
      id,
      Object.fromEntries(Object.entries(result).map(([n, c]) => [n, c.results[id].outcome])),
    ]),
  );
  assert.deepEqual(got, expected);
  assert.match(result.postgres.results.deadlock.error ?? '', /^40P01/);
  assert.match(result.postgres.results.timeout.error ?? '', /^57014/);
});

test('the fixed code passes on every database', async () => {
  const result = await matrix('fixed');
  for (const [name, { results }] of Object.entries(result))
    for (const [id, { outcome, error }] of Object.entries(results))
      assert.equal(outcome, 'passed', `${id} on ${name}: ${error}`);
});
