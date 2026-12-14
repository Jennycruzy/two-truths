import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { testDb } from "./helpers/db.ts";
import { answerRound, eligibleRounds, isStrongGrey, MIN_PLAYS_FOR_PERCENT, pickDeck, playStats } from "../src/lib/game.ts";
import * as store from "../src/lib/store.ts";

/** A site with `reds` red cards and `greys` grey cards; every card has its own two quotes on two pages. */
async function seed(reds: number, greys: number, o: { greyAgreeing?: number; domain?: string; checkReds?: boolean } = {}) {
  const d = await testDb();
  const domain = o.domain ?? "t.test";
  const [site] = await d.sql<{ id: number }>`INSERT INTO sites (domain, source, base_url, published_at) VALUES (${domain}, 'llms', ${"https://" + domain}, NOW()) RETURNING id`;
  // a census edition: every card of it is reviewed, so it may be dealt
  await d.sql`INSERT INTO scans (site_id, kind, ended, pages_read, pages_skipped, facts, reds, greys, credits_used) VALUES (${site.id}, 'census', NOW(), 1, 0, 1, 0, 0, 0)`;
  const ids: { id: number; kind: string }[] = [];
  const total = reds + greys;
  for (let i = 0; i < total; i++) {
    const [p1] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${site.id}, ${`https://${domain}/a${i}`}, 'read', ${"s" + i}, ${"Page A " + i}) RETURNING id`;
    const [p2] = await d.sql<{ id: number }>`INSERT INTO pages (site_id, url, status, sha256, title) VALUES (${site.id}, ${`https://${domain}/b${i}`}, 'read', ${"t" + i}, ${"Page B " + i}) RETURNING id`;
    const fact = async (p: number, sha: string, q: string, v: string) => (await d.sql<{ id: number }>`INSERT INTO facts (page_id, page_sha, subject, attribute, quote, quote_offset, model, value_text, unit, qualifier, dimension, unit_norm) VALUES (${p}, ${sha}, ${"Thing " + i}, 'retention', ${q}, 0, 'm', ${v}, 'days', 'exact', 'time', 's') RETURNING id`)[0].id;
    const [f1, f2] = [await fact(p1.id, "s" + i, `Kept for 3 days, item ${i}`, "3"), await fact(p2.id, "t" + i, `Kept for 7 days, item ${i}`, "7")];
    const [pr] = await d.sql<{ id: number }>`INSERT INTO pairs (fact_a, fact_b, values_differ, kind, match_level, site_id) VALUES (${f1}, ${f2}, TRUE, 'differs', 'strict', ${site.id}) RETURNING id`;
    const red = i < reds;
    const [c] = await d.sql<{ id: number }>`INSERT INTO clashes (pair_id, verdict, strength, agreeing, voted, fix_tokens_in, fix_tokens_out, grey_note) VALUES (${pr.id}, ${red ? "red" : "grey"}, ${red ? "3of3" : null}, ${red ? 3 : o.greyAgreeing ?? 0}, 3, 1, 1, ${red ? null : "Different plans."}) RETURNING id`;
    ids.push({ id: c.id, kind: red ? "clash" : "not_clash" });
  }
  // a red card is dealt only after a person checked it by hand, on a census edition too
  if (o.checkReds !== false) for (const x of ids.filter((i) => i.kind === "clash")) await store.handCheck(d, x.id, { action: "confirm" });
  return { d, site: site.id, ids };
}

describe("which cards are in the game", () => {
  it("takes solid reds and strong greys from every published site and nothing else", async () => {
    const { d, ids } = await seed(2, 3);
    const rounds = await eligibleRounds(d);
    expect(rounds.map((r) => [r.round.id, r.truth]).sort()).toEqual(ids.map((x) => [x.id, x.kind]).sort());
    expect(rounds[0].round.a.hit).toMatch(/3|7/);
    await d.sql`UPDATE sites SET published_at = NULL`;
    expect(await eligibleRounds(d)).toEqual([]);
    await d.close();
  }, 60000);

  it("leaves out a grey that the models did not all rule out, and a red nobody checked", async () => {
    const { d, ids } = await seed(2, 2, { greyAgreeing: 1, checkReds: false });
    expect(await eligibleRounds(d)).toEqual([]);
    await store.handCheck(d, ids[0].id, { action: "confirm" });
    expect((await eligibleRounds(d)).map((r) => r.round.id)).toEqual([ids[0].id]);
    await d.close();
  }, 60000);

  it("deals a red card of a census edition only once it is checked by hand, and joins it to the deck by itself then", async () => {
    const { d, ids } = await seed(2, 1, { checkReds: false });
    // the two reds are awaiting a hand check: only the grey card is dealt, and an unchecked red cannot be answered
    expect((await eligibleRounds(d)).map((r) => [r.round.id, r.truth])).toEqual([[ids[2].id, "not_clash"]]);
    expect(await answerRound(d, ids[0].id, "clash")).toBeNull();
    await store.handCheck(d, ids[0].id, { action: "confirm" });
    expect((await eligibleRounds(d)).map((r) => r.round.id).sort()).toEqual([ids[0].id, ids[2].id].sort());
    expect((await answerRound(d, ids[0].id, "clash"))?.correct).toBe(true);
    expect(await answerRound(d, ids[1].id, "clash")).toBeNull();
    await d.close();
  }, 60000);

  it("a grey ruled out by a person counts, whatever the votes", () => {
    expect(isStrongGrey({ verdict: "grey", checkedNotClash: true, voted: 3, agreeing: 2 })).toBe(true);
    expect(isStrongGrey({ verdict: "grey", checkedNotClash: false, voted: 3, agreeing: 0 })).toBe(true);
    expect(isStrongGrey({ verdict: "grey", checkedNotClash: false, voted: 3, agreeing: 1 })).toBe(false);
    expect(isStrongGrey({ verdict: "grey", checkedNotClash: false, voted: 0, agreeing: 0 })).toBe(false);
  });
});

describe("dealing a deck", () => {
  it("deals 5 to 10 rounds, about half clashes, with no repeats", async () => {
    const { d } = await seed(6, 12);
    const rounds = await eligibleRounds(d);
    for (const [n, want] of [[8, 8], [5, 5], [10, 10], [2, 5], [99, 10], [Number.NaN, 8]] as const) {
      const deck = pickDeck(rounds, n);
      expect(deck, String(n)).toHaveLength(want);
      expect(new Set(deck.map((r) => r.id)).size).toBe(want);
    }
    const kinds = pickDeck(rounds, 8).map((r) => rounds.find((x) => x.round.id === r.id)!.truth);
    expect(kinds.filter((k) => k === "clash")).toHaveLength(4);
    await d.close();
  }, 60000);

  it("uses every card when fewer exist, and tops up from the other kind", async () => {
    const { d } = await seed(2, 4);
    const rounds = await eligibleRounds(d);
    expect(pickDeck(rounds, 10)).toHaveLength(6);
    const few = await seed(1, 1);
    expect(pickDeck(await eligibleRounds(few.d), 8)).toHaveLength(2);
    await d.close();
    await few.d.close();
  }, 60000);

  it("never opens with a round the page above has already shown", async () => {
    const { d } = await seed(4, 4);
    const rounds = await eligibleRounds(d);
    const avoid = new Set([rounds.find((r) => r.truth === "clash")!.round.a.url]);
    for (let i = 0; i < 40; i++) {
      const deck = pickDeck(rounds, 8, Math.random, (r) => avoid.has(r.a.url));
      expect(avoid.has(deck[0].a.url)).toBe(false);
    }
    await d.close();
  }, 60000);

  it("the deck carries no answers", async () => {
    const { d } = await seed(2, 2);
    const deck = pickDeck(await eligibleRounds(d), 8);
    expect(JSON.stringify(deck)).not.toMatch(/truth|correct|clash":|not_clash|grey_note|Different plans/);
    await d.close();
  }, 60000);
});

describe("an answer", () => {
  it("is right or wrong against the card, stores the play, and counts how many spotted it", async () => {
    const { d, ids } = await seed(1, 1);
    const red = ids.find((x) => x.kind === "clash")!.id;
    const grey = ids.find((x) => x.kind === "not_clash")!.id;
    const a = await answerRound(d, red, "clash");
    expect(a).toMatchObject({ correct: true, truth: "clash", headline: "A clash" });
    expect(a!.explanation).toContain("3 days");
    expect(a!.stats).toEqual({ plays: 1, spotted: 1, percent: null });
    const b = await answerRound(d, grey, "clash");
    expect(b).toMatchObject({ correct: false, truth: "not_clash", headline: "Not a clash" });
    expect(b!.explanation).toContain("Different plans.");
    for (let i = 0; i < MIN_PLAYS_FOR_PERCENT; i++) await answerRound(d, red, i < 3 ? "clash" : "not_clash");
    expect(await playStats(d, red)).toEqual({ plays: 6, spotted: 4, percent: 67 });
    expect((await d.sql`SELECT picked, correct FROM plays WHERE clash_id = ${grey}`)).toEqual([{ picked: "clash", correct: false }]);
    await d.close();
  }, 60000);

  it("refuses a card that is not in the game, a bad pick, and stores nothing for them", async () => {
    const { d, ids } = await seed(1, 1, { greyAgreeing: 1 });
    const grey = ids.find((x) => x.kind === "not_clash")!.id;
    expect(await answerRound(d, grey, "clash")).toBeNull();
    expect(await answerRound(d, 99999, "clash")).toBeNull();
    expect(await answerRound(d, ids[0].id, "maybe")).toBeNull();
    expect(await d.sql`SELECT 1 FROM plays`).toEqual([]);
    await d.close();
  }, 60000);
});

describe("the page and route", () => {
  it("the play page frames the game, never opens on the landing clash, and the answer route is limited", () => {
    const page = readFileSync("src/pages/app/play.astro", "utf8");
    expect(page).toContain("Netlify's docs, 2026 in review: two pages, two answers.");
    expect(page).toContain("loadLandingCard");
    expect(page).toContain("pickDeck");
    expect(readFileSync("src/pages/api/play/answer.ts", "utf8")).toContain("allowRequest");
    const script = readFileSync("src/scripts/play.ts", "utf8");
    expect(script).toContain("% of players spotted this one");
    expect(script).toContain("Copy my result");
  });
});
