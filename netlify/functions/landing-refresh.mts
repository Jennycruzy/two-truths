import type { Config } from "@netlify/functions";
import { openDb } from "../../src/lib/db.ts";
import { userAgent } from "../../src/lib/engine.ts";
import { refreshLandingIfDue } from "../../src/lib/landing.ts";
import { purgeRateLimits } from "../../src/lib/ratelimit.ts";
import { sweepStaleChecks } from "../../src/lib/livecheck.ts";

// Runs every 6 hours. Deletes the request counts of finished windows, then reads the three Netlify pages when the card is more than 20 hours old, or when the wait after failed reads has passed, and stores the landing card. Page views only read the stored card.
// After failed reads the next attempt waits longer (see landingDue); a failure never changes the stored card.
export default async () => {
  const siteUrl = process.env.URL ?? "https://twotruths-docs.netlify.app";
  const db = openDb();
  // Each job runs on its own: a failed clean-up must not stop the refresh, and a failed refresh must not stop the clean-up.
  try {
    console.log("rate limit rows deleted", await purgeRateLimits(db));
  } catch (e) {
    console.error("rate limit clean-up failed", e instanceof Error ? e.message : "error");
  }
  try {
    console.log("stale live checks closed", JSON.stringify(await sweepStaleChecks(db)));
  } catch (e) {
    console.error("live check sweep failed", e instanceof Error ? e.message : "error");
  }
  try {
  const r = await refreshLandingIfDue(db, { userAgent: userAgent(siteUrl), timeoutMs: 8000, maxBytes: 3_000_000, fetchImpl: fetch });
  console.log("landing refresh", JSON.stringify(r));
  } catch (e) {
    console.error("landing refresh failed", e instanceof Error ? e.message : "error");
  }
};

export const config: Config = { schedule: "0 */6 * * *" };
