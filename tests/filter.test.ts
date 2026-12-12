import { describe, expect, it } from "vitest";
import { isFactSnippet, judgeSnippet } from "../src/core/filter.ts";

const keeps = [
  "Free | 3 days | Backup of the most recently published deploy only",
  "3 databases, 20 active branches, 7-day backup retention",
  "The maximum Worker size is 10 MB after compression.",
  "Each request can take up to 30 seconds.",
  "Files larger than 5MiB are rejected.",
  "The API allows 10 requests per second per key.",
  "Rate limit: 100 requests/min.",
  "REST search is limited to 9 per minute.",
  "Events cost $0.000015 each after the first million.",
  "Overage is billed at 2.5 cents per GB.",
  "You get 1,000 subrequests on the Free plan.",
  "Connections time out after 30s.",
  "Usage above 80% triggers a warning.",
  "Dependabot has no limit on open pull requests.",
  "Namespaces are unlimited on this plan.",
  "Retention is 1–90 days depending on plan.",
  "Up to 25 members are included.",
  "Run up to 5 builds at the same time.",
  "The default timeout is 26 seconds.",
  "Backups are kept for up to 7 days.",
  "Limit: 6 replicas",
  "A page can hold 128 KB of text.",
];

const drops = [
  "Netlify is a web platform for building sites.",
  "Install the CLI with npm install -g netlify-cli.",
  "See the migration guide for details.",
  "Learn more about adding team members.",
  "Released in version 3.2.1 of the plugin.",
  "In 2026 the team rewrote the docs.",
  "Step 1 is to create a repository.",
  "Click Save.",
  "",
  "ok",
];

describe("snippet filter keeps text with a number next to a unit or limit word", () => {
  for (const t of keeps) it(`keeps: ${t}`, () => expect(isFactSnippet(t)).toBe(true));
});

describe("snippet filter drops text with no hard fact", () => {
  for (const t of drops) it(`drops: ${JSON.stringify(t)}`, () => expect(isFactSnippet(t)).toBe(false));
});

describe("judgeSnippet reports the rule that matched", () => {
  it("money", () => expect(judgeSnippet("It costs $5 a month.").rule).toBe("money"));
  it("percent", () => expect(judgeSnippet("Usage above 80% is flagged.").rule).toBe("percent"));
  it("unit", () => expect(judgeSnippet("It lasts 7-day windows.").rule).toBe("unit"));
  it("unlimited", () => expect(judgeSnippet("There is no limit here.").rule).toBe("unlimited"));
  it("limit word with a plain number", () => expect(judgeSnippet("The maximum is 12.").rule).toBe("limit-word"));
  it("a limit word with only a year is not enough", () => expect(judgeSnippet("The limit changed in 2026.").keep).toBe(false));
  it("a limit word with only a version is not enough", () => expect(judgeSnippet("The default since v1.4.2 differs.").keep).toBe(false));
  it("a number inside a word is not a unit", () => expect(judgeSnippet("Use the h2 heading and v3 API.").keep).toBe(false));
});

describe("rate wording", () => {
  it("does not read the word after a year as a rate period", () => {
    expect(judgeSnippet("It shipped in 2024 as a preview").keep).toBe(false);
  });
  it("still reads a spoken rate", () => {
    expect(judgeSnippet("You can send 5 a minute").keep).toBe(true);
    expect(judgeSnippet("You can send 5 each hour").keep).toBe(true);
  });
});
