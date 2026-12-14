import type { Config } from "@netlify/functions";
import { openDb } from "../../src/lib/db.ts";
import { userAgent } from "../../src/lib/engine.ts";
import { syncFixes } from "../../src/lib/fixtracker.ts";

// Runs every 6 hours. Reads the state of the tracked GitHub pull requests and issues from GitHub's public API, signed in as nobody and
// stores it. A failure is logged and never stops the next run.
export default async () => {
  const siteUrl = process.env.URL ?? "https://twotruths-docs.netlify.app";
  try {
    const r = await syncFixes(openDb(), { fetchImpl: fetch as never, userAgent: userAgent(siteUrl) });
    console.log("fix tracker", JSON.stringify(r));
  } catch (e) {
    console.error("fix tracker failed", e instanceof Error ? e.message : "error");
  }
};

export const config: Config = { schedule: "0 */6 * * *" };
