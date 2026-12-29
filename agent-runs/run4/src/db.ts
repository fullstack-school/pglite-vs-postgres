import type { Pool } from "pg";

export interface Queryable {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/** The part of a database the app needs. PGlite already has this shape. */
export interface Db extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
}

export function fromPool(pool: Pool): Db {
  return {
    query: async <T>(sql: string, params?: unknown[]) => {
      const { rows } = await pool.query(sql, params);
      return { rows: rows as T[] };
    },

    async transaction(fn) {
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query("BEGIN");
        const result = await fn({
          query: async <T>(sql: string, params?: unknown[]) => {
            const { rows } = await client.query(sql, params);
            return { rows: rows as T[] };
          },
        });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        // If even the rollback fails, drop the connection instead of reusing it.
        await client.query("ROLLBACK").catch((e: Error) => {
          broken = e;
        });
        throw err;
      } finally {
        client.release(broken);
      }
    },
  };
}
