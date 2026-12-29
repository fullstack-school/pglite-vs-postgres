/** The one method we need; both pg's Pool and PGlite have it. */
export interface Db {
  query(text: string, params?: unknown[]): Promise<{ rows: any[] }>;
}
