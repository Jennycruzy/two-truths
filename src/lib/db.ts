// The database handle the engine code uses. In production it is Netlify Database;
// tests give it a stand-in with the same `sql` tagged-template call.
import { getDatabase } from "@netlify/database";

export interface Db {
  sql: <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]) => PromiseLike<T[]>;
}

export function openDb(): Db {
  return getDatabase() as unknown as Db;
}

/** Postgres timestamps as the driver hands them back, as ISO strings. */
export const iso = (d: Date | string | null | undefined): string | null =>
  d == null ? null : new Date(d).toISOString();
