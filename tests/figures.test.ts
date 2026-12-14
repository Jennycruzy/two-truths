import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import { BUILT_ON_NETLIFY, FIGURES_CACHE_MS, cachedFigures, figuresNow, providerOf } from "../src/lib/figures.ts";

describe("the Netlify figures shown on every page", () => {
  it("names the provider of each model", () => {
    expect(providerOf("claude-haiku-5-5")).toBe("Anthropic");
    expect(providerOf("anthropic/claude-sonnet-5-5")).toBe("Anthropic");
    expect(providerOf("gpt-5.4-nano")).toBe("OpenAI");
    expect(providerOf("gemini-3.8-flash")).toBe("Google");
    expect(providerOf("code")).toBe("other");
  });

  it("counts gateway calls, providers, credits and rows from the database, leaving out an unpublished copy", async () => {
    const d = await testDb();
    expect(await figuresNow(d)).toEqual({ calls: 0, providers: [], credits: 0, rows: 0 });
    const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url, published_at) VALUES ('t.test', 'llms', 'https://t.test', NOW()) RETURNING id`;
    const [b] = await d.sql<{ id: number }>`INSERT INTO import_batches (source) VALUES ('x') RETURNING id`;
    await d.sql`INSERT INTO pages (site_id, url, status, sha256) VALUES (${site.id}, 'https://t.test/a', 'read', 's'), (${site.id}, 'https://t.test/b', 'read', 's')`;
    await d.sql`INSERT INTO pages (site_id, url, status, sha256, import_batch) VALUES (${site.id}, 'https://t.test/z', 'read', 's', ${b.id})`;
    await d.sql`INSERT INTO model_calls (model, purpose, ok, tokens_in, tokens_out) VALUES ('claude-haiku-5-5', 'jury', TRUE, 1000, 100), ('gpt-5.4-nano', 'jury', TRUE, 1000, 100), ('gemini-3.8-flash', 'jury', TRUE, 1000, 100), ('claude-haiku-5-5', 'jury', TRUE, 10, 10)`;
    await d.sql`INSERT INTO model_calls (model, purpose, ok, tokens_in, tokens_out, import_batch) VALUES ('claude-haiku-5-5', 'jury', TRUE, 99999, 9, ${b.id})`;
    const f = await figuresNow(d);
    expect(f.calls).toBe(4);
    expect(f.providers).toEqual(["Anthropic", "Google", "OpenAI"]);
    expect(f.credits).toBeGreaterThan(0);
    expect(f.rows).toBe(1 + 2 + 4);
    await d.close();
  }, 60000);

  it("is worked out once a minute and read from the stored row in between", async () => {
    const d = await testDb();
    let t = 1_000_000;
    const a = await cachedFigures(d, () => t);
    await d.sql`INSERT INTO sites (domain, source, base_url, published_at) VALUES ('t.test', 'llms', 'https://t.test', NOW())`;
    expect((await cachedFigures(d, () => t + 30_000)).rows).toBe(a.rows);
    expect((await cachedFigures(d, () => t + FIGURES_CACHE_MS + 1000)).rows).toBe(a.rows + 1);
    await d.close();
  }, 60000);
});

describe("Netlify at the head of the app", () => {
  it("the same sentence opens the landing hero and the README", () => {
    expect(readFileSync("src/pages/index.astro", "utf8")).toContain("BUILT_ON_NETLIFY");
    expect(readFileSync("README.md", "utf8").split("\n").slice(0, 20).join("\n")).toContain(BUILT_ON_NETLIFY.replace("Built on Netlify:", "**Built on Netlify:**"));
  });
  it("every page carries the Powered by Netlify strip with the live figures", () => {
    const base = readFileSync("src/layouts/Base.astro", "utf8");
    expect(base).toContain("Powered by <b>Netlify AI Gateway</b> + <b>Netlify Database</b>");
    for (const label of ["AI Gateway calls", "providers", "credits spent", "rows stored"]) expect(base).toContain(label);
    expect(base.indexOf("netlify-strip")).toBeLessThan(base.indexOf("<main"));
  });
  it("the check page has a How it runs on Netlify panel", () => {
    expect(readFileSync("src/pages/app/check.astro", "utf8")).toContain("How it runs on Netlify");
  });
});
