// A small request limiter kept in the database, for routes that cannot use Netlify's own rate limit config.
import { createHash } from "node:crypto";
import type { Db } from "./db.ts";

/** A stable name for a caller that does not contain the address. The salt changes with the day, so it cannot be followed across days. */
export function callerBucket(route: string, address: string | null | undefined, now: () => number = Date.now): string {
  const day = new Date(now()).toISOString().slice(0, 10);
  return `${route}:${createHash("sha256").update(`${day}|${process.env.PROBE_TOKEN ?? "salt"}|${address ?? "unknown"}`).digest("hex").slice(0, 24)}`;
}

/**
 * Counts one request and says whether it is within `limit` for the current window of `windowSeconds`.
 * Rows of finished windows are removed as callers come in.
 */
export async function allowRequest(db: Db, bucket: string, limit: number, windowSeconds: number, now: () => number = Date.now): Promise<boolean> {
  const startMs = Math.floor(now() / (windowSeconds * 1000)) * windowSeconds * 1000;
  const start = new Date(startMs).toISOString();
  const [row] = await db.sql<{ hits: number }>`
    INSERT INTO rate_limits (bucket, window_start, hits) VALUES (${bucket}, ${start}, 1)
    ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_limits.hits + 1 RETURNING hits`;
  if (row.hits === 1) {
    await db.sql`DELETE FROM rate_limits WHERE window_start < ${new Date(startMs - 3600_000).toISOString()}`;
  }
  return row.hits <= limit;
}
