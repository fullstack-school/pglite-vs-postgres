import type pg from 'pg';

export type Row = Record<string, unknown>;
export interface Queryable {
  query<T = Row>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
/** What the app code needs from a database. Production passes a pg.Pool, the tests pass PGlite. */
export interface Db extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
}

/** The app's Db over a pg.Pool. */
export function fromPool(pool: pg.Pool): Db {
  return {
    query: async <T>(sql: string, params?: unknown[]) =>
      (await pool.query(sql, params)) as unknown as { rows: T[] },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const result = await fn(client as unknown as Queryable);
        await client.query('commit');
        return result;
      } catch (err) {
        await client.query('rollback');
        throw err;
      } finally {
        client.release();
      }
    },
  };
}
