// A small request limiter kept in the database, for routes that cannot use Netlify's own rate limit config.
import { createHash } from "node:crypto";
import type { Db } from "./db.ts";

/** Rows of finished windows are deleted when they are this old, by the hourly job. */
export const RATE_KEEP_SECONDS = 3600;

/**
 * A stable name for a caller that does not contain the address: a one-way hash of the address, the date and a secret salt
 * (the RATE_SALT setting). The date changes the hash daily, so a caller cannot be followed across days.
 * With no salt set nothing about the caller is stored: every caller shares one counter for the route.
 */
export function callerBucket(route: string, address: string | null | undefined, now: () => number = Date.now, salt: string | undefined = process.env.RATE_SALT): string {
  if (!salt) return `${route}:shared`;
  const day = new Date(now()).toISOString().slice(0, 10);
  return `${route}:${createHash("sha256").update(`${day}|${salt}|${address ?? "unknown"}`).digest("hex").slice(0, 24)}`;
}

/** Counts one request and says whether it is within `limit` for the current window of `windowSeconds`. */
export async function allowRequest(db: Db, bucket: string, limit: number, windowSeconds: number, now: () => number = Date.now): Promise<boolean> {
  const startMs = Math.floor(now() / (windowSeconds * 1000)) * windowSeconds * 1000;
  const start = new Date(startMs).toISOString();
  const [row] = await db.sql<{ hits: number }>`
    INSERT INTO rate_limits (bucket, window_start, hits) VALUES (${bucket}, ${start}, 1)
    ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_limits.hits + 1 RETURNING hits`;
  return row.hits <= limit;
}

/** Deletes the counts of windows that started more than RATE_KEEP_SECONDS ago. Returns how many rows went. */
export async function purgeRateLimits(db: Db, now: () => number = Date.now): Promise<number> {
  const gone = await db.sql<{ n: number }>`WITH d AS (DELETE FROM rate_limits WHERE window_start < ${new Date(now() - RATE_KEEP_SECONDS * 1000).toISOString()} RETURNING 1) SELECT count(*)::int AS n FROM d`;
  return gone[0]?.n ?? 0;
}
