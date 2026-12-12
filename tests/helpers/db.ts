// A real Postgres (PGlite) with the repo's migrations applied, behind the same
// `db.sql` tagged-template call the app uses. Lets the store run in offline tests.
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../../src/lib/db.ts";

export async function testDb(): Promise<Db & { close(): Promise<void>; exec(text: string): Promise<void> }> {
  const pg = new PGlite();
  const dir = join(process.cwd(), "netlify/database/migrations");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql")).sort()) {
    await pg.exec(readFileSync(join(dir, f), "utf8"));
  }
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    let text = strings[0];
    for (let i = 0; i < values.length; i++) text += `$${i + 1}${strings[i + 1]}`;
    const res = await pg.query(text, values as never[]);
    return res.rows;
  }) as unknown as Db["sql"];
  return { sql, close: () => pg.close(), exec: async (text: string) => void (await pg.exec(text)) };
}
