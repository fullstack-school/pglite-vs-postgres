// The one method we need. Both pg.Pool and PGlite satisfy it.
export interface Db {
  query(sql: string, params?: any[]): Promise<{ rows: any[] }>;
}
