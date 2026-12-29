import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { icuDataDir } from '@electric-sql/pglite-icu-full';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import pg from 'pg';
import { PGlite as PGlite18 } from 'pglite-18';
import { type Db, fromPool } from './db.ts';

const schema = await readFile(`${import.meta.dirname}/../schema.sql`, 'utf8');
const RESET = `drop schema public cascade; create schema public; ${schema}`;

export interface Target {
  name: string;
  db: Db;
  version: string;
  /** A second way in, for holding locks and watching them. Only a real server has one. */
  admin?: pg.Pool;
  /** Empties the database and creates the tables again. */
  reset(): Promise<unknown>;
  close(): Promise<void>;
}

/** Opens connections before the test, so overlapping calls don't wait for one to be made. */
const warm = (pool: pg.Pool) =>
  Promise.all(Array.from({ length: 4 }, () => pool.query('select pg_sleep(0.02)')));

const versionOf = async (db: Db) =>
  (await db.query<{ v: string }>("select split_part(current_setting('server_version'), ' ', 1) v"))
    .rows[0].v;

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createServer().on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

const SORT = "encoding 'UTF8' locale_provider icu icu_locale 'en-US' template template0";

/** PGlite as npm installs it, through its own query and transaction methods. */
export async function pglite(): Promise<Target> {
  const lite = await PGlite.create();
  const db = lite as unknown as Db;
  const reset = () => lite.exec(RESET);
  return { name: 'pglite', db, version: await versionOf(db), reset, close: () => lite.close() };
}

/** Serves a PGlite on a local port, for pg to connect to. */
async function serve(lite: PGlite | PGlite18, clients: number) {
  const port = await freePort();
  const db = lite as PGlite;
  // Room for one more than the pool: after a failed query the pool opens a new client at once.
  const server = new PGLiteSocketServer({ db, port, maxConnections: clients + 1 });
  await server.start();
  const pool = new pg.Pool({ host: '127.0.0.1', port, user: 'postgres', max: clients });
  pool.on('error', () => {});
  await warm(pool);
  const close = async () => {
    await pool.end();
    await server.stop();
    await lite.close();
  };
  return { db: fromPool(pool), reset: () => lite.exec(RESET), close };
}

// #region matched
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
// #endregion

/** PGlite as npm installs it, behind pglite-socket, with as many pg connections as the app opens. */
export async function pgliteSocket(): Promise<Target> {
  const served = await serve(await PGlite.create(), 10);
  return { name: 'socket', version: await versionOf(served.db), ...served };
}

export interface Server {
  url: string;
  stop(): Promise<void>;
}

/** The server in DATABASE_URL, or Postgres 18.7 from npm when there is none. */
export async function startServer(): Promise<Server> {
  if (process.env.DATABASE_URL) return { url: process.env.DATABASE_URL, stop: async () => {} };
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dir = await mkdtemp(join(tmpdir(), 'pvp-'));
  const port = await freePort();
  const server = new EmbeddedPostgres({
    databaseDir: join(dir, 'data'),
    user: 'postgres',
    password: 'postgres',
    port,
    persistent: false,
    onLog: () => {},
    onError: () => {},
  });
  await server.initialise();
  await server.start();
  return {
    url: `postgres://postgres:postgres@127.0.0.1:${port}/postgres`,
    async stop() {
      await server.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

/** A new database on a real server, with a pool for the app and one for the test. */
export async function postgres(server: Server): Promise<Target> {
  const name = `app_${randomUUID().replaceAll('-', '')}`;
  const root = new pg.Client({ connectionString: server.url });
  await root.connect();
  // The server's own sort order when it is yours, en-US on the npm build, which defaults to C.
  await root.query(`create database ${name} ${process.env.DATABASE_URL ? '' : SORT}`);
  const url = new URL(server.url);
  url.pathname = name;
  const connectionString = url.href;
  const admin = new pg.Pool({ connectionString, max: 3 });
  admin.on('error', () => {});
  const pool = new pg.Pool({ connectionString });
  pool.on('error', () => {});
  await warm(pool);
  const db = fromPool(pool);
  const close = async () => {
    await pool.end();
    await admin.end();
    await root.query(`drop database ${name} with (force)`);
    await root.end();
  };
  const reset = () => admin.query(RESET);
  return { name: 'postgres', db, version: await versionOf(db), admin, reset, close };
}
