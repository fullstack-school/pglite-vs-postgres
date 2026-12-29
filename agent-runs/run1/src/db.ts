import type { Pool, QueryResultRow } from 'pg';

export interface Queryable {
  query<T extends QueryResultRow>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/** The part of a database the app uses. PGlite already has this shape; pg needs `fromPool`. */
export interface Db extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
}

export function fromPool(pool: Pick<Pool, 'query' | 'connect'>): Db {
  return {
    query: <T extends QueryResultRow>(sql: string, params?: unknown[]) =>
      pool.query<T>(sql, params),

    async transaction(fn) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query('BEGIN');
        const result = await fn({
          query: <T extends QueryResultRow>(sql: string, params?: unknown[]) =>
            client.query<T>(sql, params),
        });
        await client.query('COMMIT');
        return result;
      } catch (err) {
        // If even ROLLBACK fails, discard the connection instead of reusing it.
        await client.query('ROLLBACK').catch((e: Error) => { broken = e; });
        throw err;
      } finally {
        client.release(broken);
      }
    },
  };
}
