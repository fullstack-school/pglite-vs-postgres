// A class with PGlite's methods and a real Postgres behind it, so a suite written for PGlite can run
// on both without an edit. Every instance is a new database on the server in SERVER_URL.
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { type Db, fromPool } from './db.ts';

export class PGlite {
  waitReady: Promise<void>;
  closed = false;
  #name = `lite_${randomUUID().replaceAll('-', '')}`;
  #pool: pg.Pool;
  #db: Db;

  constructor() {
    const url = new URL(process.env.SERVER_URL as string);
    url.pathname = this.#name;
    this.#pool = new pg.Pool({ connectionString: url.href });
    this.#pool.on('error', () => {});
    this.#db = fromPool(this.#pool);
    this.waitReady = this.#root(`create database ${this.#name}`);
  }
  static async create() {
    const db = new PGlite();
    await db.waitReady;
    return db;
  }
  async #root(sql: string) {
    const client = new pg.Client({ connectionString: process.env.SERVER_URL });
    await client.connect();
    await client.query(sql);
    await client.end();
  }
  async exec(sql: string) {
    await this.waitReady;
    await this.#pool.query(sql);
  }
  async query(sql: string, params?: unknown[]) {
    await this.waitReady;
    return this.#db.query(sql, params);
  }
  async transaction<T>(fn: Parameters<Db['transaction']>[0]) {
    await this.waitReady;
    return this.#db.transaction(fn) as Promise<T>;
  }
  async close() {
    this.closed = true;
    await this.#pool.end();
    await this.#root(`drop database ${this.#name} with (force)`);
  }
}
