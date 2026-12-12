import type { APIRoute } from "astro";
import { openDb } from "../lib/db";
import { llmsTxt } from "../lib/agent-view";

export const GET: APIRoute = async ({ url }) => {
  let domains: string[] = [];
  try {
    domains = (await openDb().sql<{ domain: string }>`SELECT domain FROM sites WHERE published_at IS NOT NULL ORDER BY domain`).map((r) => r.domain);
  } catch {
    domains = [];
  }
  return new Response(llmsTxt(url.origin, domains), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "public, max-age=0, must-revalidate", "netlify-cdn-cache-control": "public, s-maxage=300, stale-while-revalidate=600" } });
};
