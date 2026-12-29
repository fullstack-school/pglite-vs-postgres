/** The part of pg's Pool that we use. PGlite has it too, so tests can pass one in. */
export interface Db {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}
