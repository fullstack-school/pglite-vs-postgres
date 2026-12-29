// npm run agents: the suites Claude Code wrote for PGlite, unmodified, with one lock taken out of the
// code they test. Each runs on PGlite and, through swap.ts, on real Postgres.
import { spawn } from 'node:child_process';
import { cp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { startServer } from './targets.ts';

const ROUNDS = Number(process.env.ROUNDS ?? 5);
const root = join(import.meta.dirname, '..');

// #region mutations
const MUTATIONS = {
  'as written': null,
  // Reads the stock in a subquery, which Postgres doesn't run again after waiting for the row.
  'stock check': [
    /stock >= (\$\d(?:::int(?:eger)?)?)/i,
    '(SELECT stock FROM products WHERE id = $1) >= $<1>',
  ],
  // Picks the oldest waiting job without locking it.
  'job claim': [/\s*FOR UPDATE SKIP LOCKED/i, ''],
} as const;
// #endregion

type Mutation = keyof typeof MUTATIONS;

/** Copies a run and plants the bug in its source. Throws unless exactly one line changes. */
async function plant(run: string, name: Mutation) {
  const dir = join(root, '.mutants', `${run}-${name.replace(' ', '-')}`);
  await rm(dir, { recursive: true, force: true });
  await cp(join(root, 'agent-runs', run), dir, { recursive: true });
  const mutation = MUTATIONS[name];
  if (!mutation) return dir;
  const [find, put] = mutation;
  let changed = 0;
  for (const file of await readdir(join(dir, 'src'))) {
    const path = join(dir, 'src', file);
    const code = await readFile(path, 'utf8');
    const mutated = code
      .split(/(?=`)/) // SQL strings, so a comment that names the lock stays as it is
      .map((part) =>
        part.startsWith('`') || find.test(part)
          ? part.replace(find, (_, quantity) => put.replace('$<1>', quantity))
          : part,
      )
      .join('');
    if (mutated === code) continue;
    changed++;
    await writeFile(path, mutated);
  }
  if (changed !== 1) throw new Error(`${run}, ${name}: changed ${changed} files`);
  return dir;
}

/** Runs the suite and returns the names of the tests that failed. */
async function suite(dir: string, url?: string) {
  const files = (await readdir(join(dir, 'test'))).filter((f) => f.endsWith('.test.ts'));
  const args = ['--test', '--test-reporter=tap', ...files.map((f) => join('test', f))];
  if (url) args.unshift('--import', join(import.meta.dirname, 'swap.ts'));
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  const child = spawn(process.execPath, args, {
    cwd: dir,
    env: { ...env, SERVER_URL: url },
    timeout: 60_000,
  });
  let out = '';
  child.stdout.on('data', (chunk) => {
    out += chunk;
  });
  await new Promise((resolve) => child.on('close', resolve));
  if (!/^# pass \d+/m.test(out)) throw new Error(`${dir}: no result\n${out}`);
  return [...out.matchAll(/^\s*not ok \d+ - (.*)$/gm)]
    .map((m) => m[1])
    .filter((name) => !name.endsWith('.ts'));
}

export interface AgentResult {
  run: string;
  mutation: Mutation;
  /** Rounds with at least one failing test, and which tests failed. */
  pglite: { failed: number; tests: string[] };
  postgres: { failed: number; tests: string[] };
}

export async function agents(rounds = ROUNDS) {
  const server = await startServer();
  const runs = (await readdir(join(root, 'agent-runs'))).filter((f) => f.startsWith('run')).sort();
  const results: AgentResult[] = [];
  const queue: (() => Promise<void>)[] = [];
  for (const run of runs)
    for (const mutation of Object.keys(MUTATIONS) as Mutation[]) {
      const dir = await plant(run, mutation);
      const result: AgentResult = {
        run,
        mutation,
        pglite: { failed: 0, tests: [] },
        postgres: { failed: 0, tests: [] },
      };
      results.push(result);
      for (let round = 0; round < rounds; round++)
        for (const on of ['pglite', 'postgres'] as const)
          queue.push(async () => {
            const failed = await suite(dir, on === 'postgres' ? server.url : undefined);
            if (failed.length) result[on].failed++;
            result[on].tests = [...new Set([...result[on].tests, ...failed])];
          });
    }
  // A few suites at a time: more would fight over the cores, and a race needs them.
  const workers = Array.from({ length: Math.max(1, availableParallelism() >> 1) }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) await next();
  });
  await Promise.all(workers);
  await server.stop();
  await rm(join(root, '.mutants'), { recursive: true, force: true });
  return results;
}

if (import.meta.main) {
  const results = await agents();
  console.log(`Rounds with a failing test, of ${ROUNDS}`);
  console.log('run   bug planted   PGlite  Postgres');
  for (const { run, mutation, pglite, postgres } of results)
    console.log(
      `${run}  ${mutation.padEnd(12)}  ${String(pglite.failed).padEnd(6)}  ${postgres.failed}`,
    );
  const caught = [...new Set(results.flatMap((r) => r.postgres.tests))];
  console.log(`\nTests that failed on Postgres:\n${caught.map((t) => `  ${t}`).join('\n')}`);
}
