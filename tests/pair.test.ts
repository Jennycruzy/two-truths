import { describe, expect, it } from "vitest";
import { exceptionOnValue, findPairs, pairIdentity, minoritySide, PairingStopped, tokens, type PairFact } from "../src/core/pair.ts";
import { normaliseFactValue } from "../src/core/units.ts";

let n = 0;
function fact(over: Partial<PairFact> & { value: string; unit: string }): PairFact {
  const { value, unit, ...rest } = over;
  return {
    id: ++n,
    pageKey: "https://x.test/a",
    quoteOffset: 0,
    subject: "Netlify Database",
    attribute: "backup retention",
    scope: "Free plan",
    valueText: value,
    unit,
    quote: `q${n}`,
    norm: normaliseFactValue(value, unit),
    ...rest,
  };
}

const pairs = (...facts: PairFact[]) => findPairs(facts);

describe("tokens", () => {
  it("drops stop words and numbers and stems plurals", () => {
    expect([...tokens("The maximum number of Buckets, 100")]).toEqual(["maximum", "bucket"]);
  });
  it("treats max and maximum as the same word", () => expect(tokens("max size")).toEqual(tokens("maximum size")));
});

describe("findPairs: the same fact on two pages", () => {
  it("pairs 3 days with 7 days for the same subject, attribute and scope", () => {
    const r = pairs(
      fact({ pageKey: "https://x.test/backup", value: "3", unit: "days", attribute: "on-schedule backup retention" }),
      fact({ pageKey: "https://x.test/plans", value: "7", unit: "days" }),
    );
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: "differs", level: "strict" });
  });

  it("does not pair equal values written in different units", () => {
    expect(pairs(
      fact({ pageKey: "a", value: "7", unit: "days" }),
      fact({ pageKey: "b", value: "168", unit: "hours" }),
    )).toEqual([]);
  });

  it("does not pair equal values", () => {
    expect(pairs(fact({ pageKey: "a", value: "3", unit: "days" }), fact({ pageKey: "b", value: "3", unit: "days" }))).toEqual([]);
  });

  it("puts the facts in a stable order by page", () => {
    const r = pairs(fact({ pageKey: "b", value: "7", unit: "days" }), fact({ pageKey: "a", value: "3", unit: "days" }));
    expect(r[0].a.pageKey).toBe("a");
  });
});

describe("findPairs: things that are not the same fact", () => {
  it("does not pair different plans", () => {
    expect(pairs(
      fact({ pageKey: "a", value: "3", unit: "days", scope: "Free plan" }),
      fact({ pageKey: "b", value: "30", unit: "days", scope: "Pro plan" }),
    )).toEqual([]);
  });

  it("does not pair different subjects with the same attribute", () => {
    expect(pairs(
      fact({ pageKey: "a", value: "10", unit: "MB", subject: "Workers", attribute: "maximum object size", scope: "" }),
      fact({ pageKey: "b", value: "5", unit: "MB", subject: "R2", attribute: "maximum object size", scope: "" }),
    )).toEqual([]);
  });

  it("does not pair a maximum with a minimum", () => {
    expect(pairs(
      fact({ pageKey: "a", value: "1", unit: "", attribute: "default minimum compute units" }),
      fact({ pageKey: "b", value: "4", unit: "", attribute: "default maximum compute units" }),
    )).toEqual([]);
  });

  it("does not pair on-schedule with on-publish retention as strict", () => {
    const r = pairs(
      fact({ pageKey: "a", value: "3", unit: "days", attribute: "on-schedule backup retention" }),
      fact({ pageKey: "b", value: "30", unit: "days", attribute: "on-publish backup retention" }),
    );
    expect(r.every((p) => p.level === "loose")).toBe(true);
  });

  it("does not pair quantities of different kinds", () => {
    expect(pairs(
      fact({ pageKey: "a", value: "3", unit: "days" }),
      fact({ pageKey: "b", value: "3", unit: "deploys" }),
    )).toEqual([]);
  });

  it("does not pair facts with no readable value", () => {
    expect(pairs(fact({ pageKey: "a", value: "a few", unit: "days" }), fact({ pageKey: "b", value: "7", unit: "days" }))).toEqual([]);
  });

  it("does not pair facts from the same table row", () => {
    expect(pairs(
      fact({ quoteOffset: 100, quote: "row", value: "3", unit: "days" }),
      fact({ quoteOffset: 100, quote: "row", value: "7", unit: "days" }),
    )).toEqual([]);
  });

  it("does not pair two facts a few hundred characters apart on one page", () => {
    expect(pairs(
      fact({ quoteOffset: 100, value: "3", unit: "days" }),
      fact({ quoteOffset: 600, value: "7", unit: "days" }),
    )).toEqual([]);
  });

  it("pairs a code line, which sits beyond the page text, with a fact near the start of the page", () => {
    expect(pairs(
      fact({ quoteOffset: 100, value: "3", unit: "days" }),
      fact({ quoteOffset: 1_000_000_000, value: "7", unit: "days" }),
    )).toHaveLength(1);
  });

  it("does not pair two facts that came from one snippet, however far apart they sit", () => {
    expect(pairs(
      fact({ quoteOffset: 100, value: "3", unit: "days", snippet: "s1" }),
      fact({ quoteOffset: 9000, value: "7", unit: "days", snippet: "s1" }),
    )).toEqual([]);
  });

});

describe("findPairs: same page, far apart", () => {
  it("pairs two facts far apart on one page", () => {
    const r = pairs(fact({ quoteOffset: 100, value: "5", unit: "databases", attribute: "databases" }), fact({ quoteOffset: 9000, value: "50", unit: "databases", attribute: "databases" }));
    expect(r).toHaveLength(1);
  });
});

describe("findPairs: ranges, ceilings and unlimited", () => {
  it("compares ranges as ranges", () => {
    const r = pairs(
      fact({ pageKey: "a", value: "30-90", unit: "days", attribute: "retention", scope: "" }),
      fact({ pageKey: "b", value: "1-90", unit: "days", attribute: "retention", scope: "" }),
    );
    expect(r).toHaveLength(1);
  });

  it("does not pair up to 10 with an exact 10", () => {
    expect(pairs(
      fact({ pageKey: "a", value: "up to 10", unit: "MB", scope: "" }),
      fact({ pageKey: "b", value: "10", unit: "MB", scope: "" }),
    )).toEqual([]);
  });

  it("pairs no limit with a number", () => {
    const r = pairs(
      fact({ pageKey: "a", value: "no limit", unit: "", subject: "Dependabot", attribute: "open pull requests", scope: "" }),
      fact({ pageKey: "b", value: "10", unit: "pull requests", subject: "Dependabot", attribute: "open pull requests", scope: "" }),
    );
    expect(r).toHaveLength(1);
  });
});

describe("findPairs: unit wording", () => {
  it("marks 10 MB against 10 MiB as unit wording, not a clash", () => {
    const r = pairs(
      fact({ pageKey: "a", value: "10", unit: "MB", scope: "", attribute: "maximum upload size" }),
      fact({ pageKey: "b", value: "10", unit: "MiB", scope: "", attribute: "maximum upload size" }),
    );
    expect(r).toHaveLength(1);
    expect(r[0].kind).toBe("unit_wording");
  });
});

describe("findPairs: loose matches", () => {
  it("marks a fact with no scope against a scoped fact as loose", () => {
    const r = pairs(
      fact({ pageKey: "a", value: "3", unit: "days", scope: "" }),
      fact({ pageKey: "b", value: "7", unit: "days", scope: "Free plan" }),
    );
    expect(r).toHaveLength(1);
    expect(r[0].level).toBe("loose");
  });

  it("can be limited to strict matches", () => {
    const facts = [
      fact({ pageKey: "a", value: "3", unit: "days", scope: "" }),
      fact({ pageKey: "b", value: "7", unit: "days", scope: "Free plan" }),
    ];
    expect(findPairs(facts, { levels: ["strict"] })).toEqual([]);
  });

  it("finds every pair when three facts disagree", () => {
    const r = pairs(
      fact({ pageKey: "a", value: "3", unit: "days" }),
      fact({ pageKey: "b", value: "7", unit: "days" }),
      fact({ pageKey: "c", value: "30", unit: "days" }),
    );
    expect(r).toHaveLength(3);
  });
});

describe("findPairs: units, scopes and wording", () => {
  it("compares a count named with and without its noun: subrequests per request and per request", () => {
    const r = pairs(
      fact({ pageKey: "a", subject: "Workers", attribute: "subrequests per request", scope: "Workers Paid", value: "1,000", unit: "subrequests per request" }),
      fact({ pageKey: "b", subject: "Workers", attribute: "subrequests per request", scope: "Workers Paid", value: "10,000", unit: "per request" }),
    );
    expect(r).toHaveLength(1);
    expect(r[0].level).toBe("strict");
  });

  it("does not treat Workers Free and Workers Paid as one scope because they share a word", () => {
    expect(pairs(
      fact({ pageKey: "a", subject: "Workers", attribute: "subrequests per request", scope: "Workers Free", value: "50", unit: "per request" }),
      fact({ pageKey: "b", subject: "Workers", attribute: "subrequests per request", scope: "Workers Paid", value: "10,000", unit: "per request" }),
    )).toEqual([]);
  });

  it("does not treat production and development instances as one scope", () => {
    expect(pairs(
      fact({ pageKey: "a", subject: "Backend API", attribute: "request rate", scope: "production instance", value: "100", unit: "requests per second" }),
      fact({ pageKey: "b", subject: "Backend API", attribute: "request rate", scope: "development instance", value: "10", unit: "requests per second" }),
    )).toEqual([]);
  });

  it("compares a rate over a window of seconds with a rate per second", () => {
    const r = pairs(
      fact({ pageKey: "a", subject: "Backend API", attribute: "request rate", scope: "production instance", value: "100", unit: "requests per second" }),
      fact({ pageKey: "b", subject: "Backend API", attribute: "general rate", scope: "production instance", value: "2000", unit: "requests per 10 seconds" }),
    );
    expect(r).toHaveLength(1);
  });

  it("treats a volume tier and a phrase like 'above 1 million' as the same scope when the spans overlap", () => {
    const r = pairs(
      fact({ pageKey: "a", subject: "Product Analytics", attribute: "usage-based price", scope: "events above 1 million per month", value: "$0.000015", unit: "per event" }),
      fact({ pageKey: "b", subject: "Product Analytics", attribute: "price per event", scope: "monthly volume 1,000,001 - 2,000,000", value: "$0.00005", unit: "per event" }),
    );
    expect(r).toHaveLength(1);
    expect(r[0].level).toBe("loose");
  });

  it("keeps two volume tiers apart when their spans do not overlap", () => {
    expect(pairs(
      fact({ pageKey: "a", subject: "Product Analytics", attribute: "price per event", scope: "2,000,001 - 15,000,000", value: "$0.0000343", unit: "per event" }),
      fact({ pageKey: "b", subject: "Product Analytics", attribute: "price per event", scope: "100,000,001 - 250,000,000", value: "$0.000015", unit: "per event" }),
    )).toEqual([]);
  });

  it("does not pair a general rule with the exception it names", () => {
    expect(pairs(
      fact({ pageKey: "a", subject: "search endpoints", attribute: "rate limit", scope: "authenticated", value: "30", unit: "requests per minute", quote: "up to 30 requests per minute for all search endpoints except for the Search code endpoint" }),
      fact({ pageKey: "a", quoteOffset: 9000, subject: "Search code endpoint", attribute: "rate limit", scope: "authenticated", value: "10", unit: "requests per minute", quote: "10 requests per minute" }),
    )).toEqual([]);
  });

  it("does not pair storage per account with storage per object", () => {
    expect(pairs(
      fact({ pageKey: "a", subject: "Durable Objects", attribute: "storage per Durable Object", scope: "", value: "10", unit: "GB" }),
      fact({ pageKey: "b", subject: "Durable Objects", attribute: "storage per account", scope: "", value: "50", unit: "GB" }),
    )).toEqual([]);
  });

  it("pairs the same subject and scope when the attribute is worded differently but shares a word", () => {
    const r = pairs(
      fact({ pageKey: "a", subject: "databases", attribute: "database creation limit per account", scope: "Free plan", value: "5", unit: "databases per account" }),
      fact({ pageKey: "b", subject: "databases", attribute: "databases included", scope: "Free plan", value: "50", unit: "databases" }),
    );
    expect(r).toHaveLength(1);
    expect(r[0].level).toBe("loose");
  });

  it("reads a bare number against a size attribute as bytes and compares it with a size in MiB", () => {
    const r = pairs(
      fact({ pageKey: "a", subject: "SMTP", attribute: "maximum message size", scope: "", value: "5242880", unit: "", norm: normaliseFactValue("5242880", "", "maximum message size") }),
      fact({ pageKey: "b", subject: "SMTP", attribute: "maximum message size", scope: "", value: "25", unit: "MiB" }),
    );
    expect(r).toHaveLength(1);
  });
});

describe("tokens", () => {
  it("stems databases to database and processes to process", () => {
    expect([...tokens("databases")]).toEqual(["database"]);
    expect([...tokens("processes")]).toEqual(["process"]);
    expect([...tokens("branches boxes")]).toEqual(["branch", "box"]);
  });
});

describe("findPairs: the candidate stage", () => {
  const withCandidates = (...fs: PairFact[]) => findPairs(fs, { levels: ["strict", "loose", "candidate"] });

  it("lines up retention on one page with data available on another through the synonym map", () => {
    const r = withCandidates(
      fact({ pageKey: "a", pageTitle: "Observability", subject: "Metrics", attribute: "retention period", scope: "", value: "90", unit: "days" }),
      fact({ pageKey: "b", pageTitle: "Metrics", subject: "Metrics", attribute: "metrics data available", scope: "each project", value: "30", unit: "days" }),
    );
    expect(r).toHaveLength(1);
    expect(r[0].level).toBe("candidate");
  });

  it("is not listed unless asked for", () => {
    expect(pairs(
      fact({ pageKey: "a", subject: "Metrics", attribute: "retention period", scope: "", value: "90", unit: "days" }),
      fact({ pageKey: "b", subject: "Metrics", attribute: "metrics data available", scope: "each project", value: "30", unit: "days" }),
    )).toEqual([]);
  });

  it("links a subject that is a place a setting lives (Namespace) to the product named in the page address", () => {
    const r = withCandidates(
      fact({ pageKey: "a", pageUrl: "https://docs.temporal.io/evaluate/features", subject: "Temporal", attribute: "application state retention", scope: "Temporal Cloud", value: "30-90", unit: "days" }),
      fact({ pageKey: "b", pageUrl: "https://docs.temporal.io/cloud/limits", subject: "Namespace", attribute: "retention period range", scope: "", value: "1-90", unit: "days" }),
    );
    expect(r).toHaveLength(1);
    expect(r[0].level).toBe("candidate");
  });

  it("does not link a place-name subject to a different product", () => {
    expect(withCandidates(
      fact({ pageKey: "a", pageUrl: "https://docs.one.test/features", subject: "Postgres", attribute: "retention", scope: "", value: "30", unit: "days" }),
      fact({ pageKey: "b", pageUrl: "https://docs.two.test/limits", subject: "Namespace", attribute: "retention period", scope: "", value: "1-90", unit: "days" }),
    )).toEqual([]);
  });

  it("does not pair two named scopes that differ, and does not pair a different property", () => {
    expect(withCandidates(
      fact({ pageKey: "a", subject: "Metrics", attribute: "retention period", scope: "Free plan", value: "90", unit: "days" }),
      fact({ pageKey: "b", subject: "Metrics", attribute: "data available", scope: "Enterprise", value: "30", unit: "days" }),
    )).toEqual([]);
    expect(withCandidates(
      fact({ pageKey: "a", subject: "Metrics", attribute: "request timeout", scope: "", value: "90", unit: "days" }),
      fact({ pageKey: "b", subject: "Metrics", attribute: "data available", scope: "", value: "30", unit: "days" }),
    )).toEqual([]);
  });

  it("still keeps strict pairs strict", () => {
    const r = withCandidates(
      fact({ pageKey: "a", value: "3", unit: "days" }),
      fact({ pageKey: "b", value: "7", unit: "days" }),
    );
    expect(r[0].level).toBe("strict");
  });
});

describe("minoritySide", () => {
  it("picks the side fewer other pages agree with", () => {
    const x = fact({ pageKey: "backup", value: "3", unit: "days" });
    const y = fact({ pageKey: "plans", value: "7", unit: "days" });
    const third = fact({ pageKey: "billing", value: "3", unit: "days" });
    expect(minoritySide([x, y, third], { a: x, b: y })).toBe("b");
    expect(minoritySide([x, y, third], { a: y, b: x })).toBe("a");
  });
  it("returns b on a tie", () => {
    const x = fact({ pageKey: "a", value: "3", unit: "days" });
    const y = fact({ pageKey: "b", value: "7", unit: "days" });
    expect(minoritySide([x, y], { a: x, b: y })).toBe("b");
  });
});

describe("findPairs: volume tiers start in the same place", () => {
  it("compares the tier that starts just above a threshold, and not a later tier", () => {
    const above = fact({ pageKey: "a", subject: "Product Analytics", attribute: "usage-based price", scope: "events above 1 million per month", value: "$0.000015", unit: "per event" });
    const next = fact({ pageKey: "b", subject: "Product Analytics", attribute: "price per event", scope: "monthly volume 1,000,001 - 2,000,000", value: "$0.00005", unit: "per event" });
    const later = fact({ pageKey: "c", subject: "Product Analytics", attribute: "price per event", scope: "monthly volume 2,000,001 - 15,000,000", value: "$0.0000343", unit: "per event" });
    expect(pairs(above, next)).toHaveLength(1);
    expect(pairs(above, later)).toEqual([]);
  });
});

import { scopeRange } from "../src/core/pair.ts";

describe("scopeRange", () => {
  it("reads between, above and below spans", () => {
    expect(scopeRange("monthly volume 1,000,001 - 2,000,000")).toEqual([1000001, 2000000]);
    expect(scopeRange("events above 1 million")).toEqual([1000000, Infinity]);
    expect(scopeRange("first 500 requests")).toEqual([0, 500]);
    expect(scopeRange("1 - 2 million events")).toEqual([1000000, 2000000]);
  });
  it("leaves small numbers and plain scopes alone", () => {
    expect(scopeRange("Free plan")).toBeNull();
    expect(scopeRange("1-5 users")).toBeNull();
  });
  it("does not read two years as a span of amounts", () => {
    expect(scopeRange("2024-2025")).toBeNull();
    expect(scopeRange("plans from 2023 to 2025")).toBeNull();
  });
});

describe("pairing a large site", () => {
  const mk = (i: number, subject: string, attribute: string, value: number, page: string): PairFact => ({
    id: i, pageKey: page, quoteOffset: i * 2000, subject, attribute, scope: "", valueText: String(value), unit: "MB",
    quote: `${subject} ${attribute} is ${value} MB (${i})`, norm: normaliseFactValue(String(value), "MB"), snippet: `s${i}`,
  });
  it("finds the same pairs through the buckets as by comparing every fact with every other", () => {
    const facts: PairFact[] = [];
    let n = 0;
    for (const subject of ["Queues", "Workers", "Storage", "Streams"]) {
      for (const attribute of ["message size", "retention period", "batch size"]) {
        for (const page of ["a", "b", "c"]) facts.push(mk(n++, subject, attribute, 10 + (page === "c" ? 5 : 0) + n % 2, page + subject));
      }
    }
    const fast = findPairs(facts, { levels: ["strict", "loose", "candidate"] });
    const all = findPairs(facts, { levels: ["strict", "loose", "candidate"], compareAll: true });
    expect(fast.length).toBeGreaterThan(0);
    expect(fast.map((p) => [p.a.id, p.b.id, p.level])).toEqual(all.map((p) => [p.a.id, p.b.id, p.level]));
  });
  it("pairs a 20,000-fact site within a few seconds", () => {
    const facts: PairFact[] = [];
    for (let i = 0; i < 20_000; i++) facts.push(mk(i, `Product${i >> 1}`, `feature${i >> 1} size`, 10 + (i % 2), `page${i}`));
    const t0 = Date.now();
    const pairs = findPairs(facts, { levels: ["strict", "loose", "candidate"] });
    const took = Date.now() - t0;
    expect(pairs.length).toBe(10_000);
    expect(took).toBeLessThan(8000);
  }, 30000);
  it("stops at the deadline", () => {
    const facts = Array.from({ length: 50 }, (_, i) => mk(i, "Queues", "message size", 10 + i, `p${i}`));
    expect(() => findPairs(facts, { shouldStop: () => true })).toThrow(PairingStopped);
  });
});

describe("rule: an exception only counts when it is stated on the fact's own value", () => {
  it("sees an exception in the sentence or cell that holds the value", () => {
    expect(exceptionOnValue({ quote: "30 per minute for all endpoints except search", valueText: "30 per minute" })).toBe(true);
    expect(exceptionOnValue({ quote: "Limit | 30 per minute excluding search | Pro", valueText: "30 per minute" })).toBe(true);
    expect(exceptionOnValue({ quote: "Rate limits apply. 30 per minute, other than search.", valueText: "30 per minute" })).toBe(true);
  });
  it("ignores an exception in another sentence, another cell or another line of the quote", () => {
    for (const quote of [
      "The limit is 30 per minute. Everything except search is billed.",
      "Plan | 30 per minute | Except for trials, invoices are monthly",
      "30 per minute\\nExcluding weekends the office is open",
      "30 per minute; apart from that, nothing else applies",
    ]) expect(exceptionOnValue({ quote: quote.split("\\n").join("\n"), valueText: "30 per minute" }), quote).toBe(false);
  });
  it("says no when the value cannot be found in the quote", () => {
    expect(exceptionOnValue({ quote: "except search", valueText: "" })).toBe(false);
    expect(exceptionOnValue({ quote: "except search", valueText: "99" })).toBe(false);
  });
});

describe("rule: an exception counts only for the whole number, in its unit, in its own sentence", () => {
  it("reads 30/min and 30 per minute as the same value", () => {
    expect(exceptionOnValue({ quote: "30/min for all endpoints except search", valueText: "30 per minute", unit: "per minute" })).toBe(true);
    expect(exceptionOnValue({ quote: "30 requests per minute, other than search", valueText: "30", unit: "requests/min" })).toBe(true);
  });
  it("does not find 30 inside 130, 300, 30.5 or 1,300", () => {
    for (const quote of ["130 per minute except search", "300 per minute except search", "30.5 per minute except search", "1,300 per minute except search"]) {
      expect(exceptionOnValue({ quote, valueText: "30", unit: "per minute" }), quote).toBe(false);
    }
  });
  it("does not count the number when the unit that follows it is another one", () => {
    expect(exceptionOnValue({ quote: "30 days of history, except search", valueText: "30", unit: "per minute" })).toBe(false);
    expect(exceptionOnValue({ quote: "Limit is 30 per minute. 30 seats, except trials", valueText: "30", unit: "per minute" })).toBe(false);
  });
  it("finds the value in the clause that has the exception even when another clause repeats the number", () => {
    expect(exceptionOnValue({ quote: "Free: 30 per minute. Pro: 30/min except search", valueText: "30 per minute", unit: "per minute" })).toBe(true);
  });
});

/** Facts that look like a real docs site: 40 products, three-word attributes drawn from 25 common docs words, real units. */
const DOC_WORDS = ["size", "request", "limit", "memory", "timeout", "duration", "retention", "storage", "bandwidth", "build", "concurrent", "function", "deploy", "bucket", "cache", "rate", "queue", "message", "payload", "connection", "database", "branch", "seat", "log", "minute"];
const DOC_UNITS: [string, string[]][] = [["MB", ["size", "storage", "memory", "payload"]], ["requests", ["request", "rate", "limit"]], ["seconds", ["timeout", "duration"]], ["days", ["retention", "log"]], ["", ["concurrent", "connection", "seat"]]];
function docsSite(n: number, durationExtra = 0, seed = 5): PairFact[] {
  let state = seed;
  const r = () => (state = (state * 1664525 + 1013904223) % 4294967296) / 4294967296;
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const facts: PairFact[] = [];
  const add = (i: number, attribute: string, unit: string, subject: string) => {
    const value = String(1 + Math.floor(r() * 500));
    facts.push({ id: i, pageKey: "page" + (i % 900), quoteOffset: Math.floor(i / 900) * 2000, subject, attribute, scope: r() < 0.3 ? pick(["Free plan", "Pro plan", "Enterprise"]) : "",
      valueText: value, unit, quote: `${subject} ${attribute} is ${value} ${unit} (${i})`, norm: normaliseFactValue(value, unit, attribute), snippet: "s" + i });
  };
  for (let i = 0; i < n; i++) {
    const [unit, hints] = pick(DOC_UNITS);
    add(i, [...new Set([pick(hints), pick(DOC_WORDS), pick(DOC_WORDS)])].join(" "), unit, "Product" + Math.floor(r() * 40));
  }
  for (let i = 0; i < durationExtra; i++) add(n + i, "duration", pick(["seconds", "minutes", "ms"]), "Product" + Math.floor(r() * 40));
  return facts;
}
const allLevels = { levels: ["strict", "loose", "candidate"] as ("strict" | "loose" | "candidate")[] };
const ids = (ps: ReturnType<typeof findPairs>) => ps.map((p) => `${p.a.id}-${p.b.id}-${p.level}`).sort();

describe("attack: pairing on realistic docs facts", () => {
  it("finds the same pairs through the buckets as by comparing every fact with every other (700 facts, three seeds)", () => {
    for (const seed of [1, 2, 3]) {
      const facts = docsSite(650, 50, seed);
      const fast = findPairs(facts, allLevels);
      expect(fast.length).toBeGreaterThan(50);
      expect(ids(fast)).toEqual(ids(findPairs(facts, { ...allLevels, compareAll: true })));
    }
  }, 120000);

  it("keeps no list of visited pairs, so it cannot run out of set space", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("src/core/pair.ts", "utf8");
    expect(src).not.toMatch(/new Set<number>\(\)/);
    expect(src).not.toContain("seen.has");
  });

  it("pairs 5,000 realistic facts (measured about 3 s on the shared box) within 30 s", () => {
    const t0 = Date.now();
    const pairs = findPairs(docsSite(5000), allLevels);
    expect(pairs.length).toBeGreaterThan(10_000);
    expect(Date.now() - t0).toBeLessThan(30_000);
  }, 60000);

  it("stops cleanly, with the pairs found so far, on 20,000 realistic facts and on an all-duration bucket of 6,000, and never throws a RangeError", () => {
    for (const facts of [docsSite(20_000), docsSite(0, 6000)]) {
      const t0 = Date.now();
      let stopped: PairingStopped | null = null;
      try {
        findPairs(facts, allLevels);
      } catch (e) {
        if (e instanceof RangeError) throw e;
        if (!(e instanceof PairingStopped)) throw e;
        stopped = e;
      }
      expect(stopped, "dense realistic data ends at the pair limit").not.toBeNull();
      expect(stopped!.message).toContain("50000 new pairs");
      expect(stopped!.partial.length).toBe(50_000);
      expect(Date.now() - t0).toBeLessThan(90_000);
    }
  }, 240000);

  it("stops at the work limit and at the deadline inside one big bucket, with partial results", () => {
    const facts = docsSite(0, 3000);
    expect(() => findPairs(facts, { ...allLevels, maxWork: 200_000, maxPairs: 1e9 })).toThrow(PairingStopped);
    try {
      findPairs(facts, { ...allLevels, maxWork: 200_000, maxPairs: 1e9 });
    } catch (e) {
      expect((e as PairingStopped).partial.length).toBeGreaterThan(0);
    }
    let calls = 0;
    try {
      findPairs(facts, { ...allLevels, maxPairs: 1e9, shouldStop: () => ++calls > 5 });
      throw new Error("did not stop");
    } catch (e) {
      expect(e).toBeInstanceOf(PairingStopped);
      expect((e as PairingStopped).message).toContain("deadline");
      expect(calls).toBeLessThan(50);
    }
  }, 60000);

  it("visits each pair once whatever order the facts come in", () => {
    const facts = docsSite(400, 0, 9);
    const forward = ids(findPairs(facts, allLevels));
    const reversed = ids(findPairs([...facts].reverse(), allLevels));
    expect(reversed).toEqual(forward);
    expect(new Set(forward).size).toBe(forward.length);
  });
});

describe("limits: exact fit, work counted every candidate, and runs that rotate", () => {
  const stopOf = (f: () => unknown): PairingStopped => {
    try {
      f();
    } catch (e) {
      if (e instanceof PairingStopped) return e;
      throw e;
    }
    throw new Error("did not stop");
  };

  it("a site with exactly the limit finishes as a normal run, and one more pair stops it", () => {
    const facts = docsSite(300, 0, 4);
    const all = findPairs(facts, allLevels);
    expect(all.length).toBeGreaterThan(20);
    expect(findPairs(facts, { ...allLevels, maxPairs: all.length })).toHaveLength(all.length);
    const e = stopOf(() => findPairs(facts, { ...allLevels, maxPairs: all.length - 1 }));
    expect(e.partial).toHaveLength(all.length - 1);
  });

  it("looks at no more candidates than the work limit, however small it is", () => {
    const facts = docsSite(0, 400);
    for (const maxWork of [1, 10, 11, 1000]) {
      const e = stopOf(() => findPairs(facts, { ...allLevels, maxWork, maxPairs: 1e9 }));
      expect(e.work, `maxWork ${maxWork}`).toBeLessThanOrEqual(maxWork);
    }
  });

  it("runs that keep hitting the limit start further on each time and add only new pairs, so together they find every pair", () => {
    const facts = docsSite(400, 0, 6);
    const everything = findPairs(facts, allLevels);
    const all = ids(everything);
    const known = new Set<string>();
    const limit = Math.ceil(all.length / 5);
    let from: string | null = null;
    let runs = 0;
    let last: string[] = [];
    for (; runs < 40; runs++) {
      try {
        last = ids(findPairs(facts, { ...allLevels, maxPairs: limit, from, known }));
        break;
      } catch (e) {
        if (!(e instanceof PairingStopped)) throw e;
        const before = known.size;
        for (const p of e.partial) known.add(pairIdentity(p.a, p.b));
        expect(known.size, "a run that stops adds something").toBeGreaterThan(before);
        from = e.resumeAt;
      }
    }
    expect(runs).toBeGreaterThan(1);
    expect(runs).toBeLessThan(40);
    expect(last).toEqual(all);
  }, 60000);

  it("starting at a later bucket finds the same pairs as starting at the first", () => {
    const facts = docsSite(300, 0, 8);
    const all = ids(findPairs(facts, allLevels));
    for (const from of ["p:size", "t:memory", "t:zzz"]) expect(ids(findPairs(facts, { ...allLevels, from }))).toEqual(all);
  });
});

describe("one bucket bigger than a run's budget is finished over several runs", () => {
  it("ten runs with a small work budget find every pair of one huge bucket, never restarting it", () => {
    const facts = Array.from({ length: 14 }, (_, i) => fact({ pageKey: `p${i}`, pageUrl: `https://docs.big.test/p${i}`, subject: "Namespace", attribute: "retention period", scope: "", value: String(i + 2), unit: "days" }));
    const all = findPairs(facts, { levels: ["strict", "loose"] });
    expect(all.length).toBeGreaterThan(60);
    const seen = new Set<string>();
    let from: string | null = null;
    let runs = 0;
    for (; runs < 10; runs++) {
      try {
        for (const p of findPairs(facts, { levels: ["strict", "loose"], maxWork: 150, from, wrap: false, known: new Set() })) seen.add(`${p.a.pageKey}|${p.b.pageKey}`);
        from = null;
        break;
      } catch (e) {
        if (!(e instanceof PairingStopped)) throw e;
        for (const p of e.partial) seen.add(`${p.a.pageKey}|${p.b.pageKey}`);
        expect(e.resumeAt, "a stop inside the bucket says where inside it").not.toBeNull();
        from = e.resumeAt;
      }
    }
    expect(runs, "finished within ten runs").toBeLessThan(10);
    expect(seen.size).toBe(all.length);
  });
  it("a work stop inside a bucket resumes after the candidates already handled, not at the start of the bucket", () => {
    const facts = Array.from({ length: 8 }, (_, i) => fact({ pageKey: `p${i}`, pageUrl: `https://docs.big.test/p${i}`, subject: "Namespace", attribute: "retention period", scope: "", value: String(i + 2), unit: "days" }));
    let first: PairingStopped | null = null;
    try {
      findPairs(facts, { levels: ["strict", "loose"], maxWork: 5 });
    } catch (e) {
      first = e as PairingStopped;
    }
    expect(first?.resumeAt).toMatch(/\u0001[1-9]/);
  });
});
