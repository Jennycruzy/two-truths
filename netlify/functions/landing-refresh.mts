import type { Config } from "@netlify/functions";
import { openDb } from "../../src/lib/db.ts";
import { userAgent } from "../../src/lib/engine.ts";
import { refreshLandingIfDue } from "../../src/lib/landing.ts";

// Runs every hour. Reads the three Netlify pages when the card is more than 20 hours old, or when the wait after failed reads has passed, and stores the landing card. Page views only read the stored card.
// After failed reads the next attempt waits longer (see landingDue); a failure never changes the stored card.
export default async () => {
  const siteUrl = process.env.URL ?? "https://twotruths-docs.netlify.app";
  const r = await refreshLandingIfDue(openDb(), { userAgent: userAgent(siteUrl), timeoutMs: 8000, maxBytes: 3_000_000, fetchImpl: fetch });
  console.log("landing refresh", JSON.stringify(r));
};

export const config: Config = { schedule: "@hourly" };
