/** The part of pg's Pool we use. PGlite has the same method, so tests can pass it in directly. */
export interface Db {
  query(text: string, params?: any[]): Promise<{ rows: any[] }>;
}
