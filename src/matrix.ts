// npm run matrix: every check on every database, against the buggy code (or --fixed).
// Each database runs in its own process, so a hang or PGlite's busy thread can't touch the others.
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { checks, type Result, runCheck, type Which } from './checks.ts';
import * as targets from './targets.ts';

export const NAMES = ['pglite', 'matched', 'socket', 'postgres'] as const;
export type Name = (typeof NAMES)[number];
type Column = { version: string; results: Record<string, Result> };

async function column(name: Name, which: Which): Promise<Column> {
  const server = name === 'postgres' ? await targets.startServer() : undefined;
  const open = {
    pglite: targets.pglite,
    matched: targets.pgliteMatched,
    socket: targets.pgliteSocket,
    postgres: () => targets.postgres(server as targets.Server),
  }[name];
  let target = await open();
  const { version } = target;
  const results: Record<string, Result> = {};
  for (const check of checks) {
    results[check.id] = await runCheck(target, check, which);
    if (results[check.id].outcome === 'passed') continue;
    // A failed check can leave the connection in any state, so the next one gets a new database.
    if (results[check.id].outcome === 'failed') await target.close();
    target = await open();
  }
  await target.close();
  await server?.stop();
  return { version, results };
}

export async function matrix(which: Which) {
  const columns = NAMES.map(async (name) => {
    const child = fork(import.meta.filename, [name, which]);
    const exited = once(child, 'exit').then(() => {
      throw new Error(`${name} stopped before it reported`);
    });
    const [message] = await Promise.race([once(child, 'message'), exited]);
    await once(child, 'exit');
    return [name, message as Column] as const;
  });
  return Object.fromEntries(await Promise.all(columns)) as Record<Name, Column>;
}

if (process.send) {
  const [name, which] = process.argv.slice(2) as [Name, Which];
  const done = () => (name === 'postgres' ? process.disconnect() : process.exit());
  process.send(await column(name, which), done);
} else if (import.meta.main) {
  const which = process.argv.includes('--fixed') ? 'fixed' : 'buggy';
  const result = await matrix(which);
  if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2));
  else {
    const word = { passed: 'missed', failed: 'caught', hung: 'hangs' };
    const cell = (r: Result) => (which === 'fixed' ? r.outcome : word[r.outcome]).padEnd(10);
    console.log(''.padEnd(16) + NAMES.map((n) => n.padEnd(10)).join(''));
    console.log('Postgres'.padEnd(16) + NAMES.map((n) => result[n].version.padEnd(10)).join(''));
    for (const { id } of checks)
      console.log(id.padEnd(16) + NAMES.map((n) => cell(result[n].results[id])).join(''));
  }
}
