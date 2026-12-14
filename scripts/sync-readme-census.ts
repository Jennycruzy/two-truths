// Rewrites the census figures in README.md from the engine status of a running copy of the app, so no census number in the README
// is typed by hand. Run: node scripts/sync-readme-census.ts https://twotruths-docs.netlify.app
import { readFileSync, writeFileSync } from "node:fs";
import { sortSites } from "../src/lib/census-view.ts";
import type { EngineStatus } from "../src/lib/status.ts";

const base = process.argv[2];
if (!base) throw new Error("give the address of the app, for example https://twotruths-docs.netlify.app");
const status = (await (await fetch(`${base.replace(/\/$/, "")}/api/engine/status`)).json()) as EngineStatus;
const n = (x: number) => x.toLocaleString("en-US");

const sites = sortSites(status.sites.filter((s) => s.edition === "census"));
const sum = (f: (s: (typeof sites)[number]) => number) => sites.reduce((t, s) => t + f(s), 0);
const reds = sum((s) => s.cards.red);
const checked = sum((s) => s.cards.redCheckedByHand);
const waiting = reds - checked;

// the first line is the figures every surface shows (the landing strip, the census page, the status JSON): read from the status as they are
const t = status.totals;
const lines = [
  `**${n(t.sites)} docs sites checked: ${n(t.pagesRead)} pages read, ${n(t.facts)} facts extracted.** ${n(sites.length)} of them are saved census editions with ${n(reds)} red cards between them: ${n(checked)} checked by hand against the live pages${waiting > 0 ? `, ${n(waiting)} waiting for that check and not claimed as clashes yet` : ""}. ${n(sum((s) => s.cards.grey))} more pairs had different numbers but were ruled not the same fact (grey).`,
  "",
  "| Site | Red cards | Checked by hand | Grey cards | Facts | Pages read |",
  "|---|---|---|---|---|---|",
  ...sites.map((s) => `| [${s.domain}](https://twotruths-docs.netlify.app/app/site/${s.domain}) | ${n(s.cards.red)} | ${n(s.cards.redCheckedByHand)} | ${n(s.cards.grey)} | ${n(s.facts)} | ${s.plan || s.read < s.listed ? `${n(s.read)} of ${n(s.listed)}` : `all ${n(s.listed)}`} |`),
];
const netlify = status.sites.find((s) => s.domain === "docs.netlify.com");
if (netlify && netlify.charsBefore > 0) {
  lines.push("", `Netlify's docs were read in full: ${n(netlify.listed)} pages, and the filter kept ${n(netlify.charsAfter)} of ${n(netlify.charsBefore)} characters (1 in ${Math.round(netlify.reductionRatio)}).`);
}

const text = readFileSync("README.md", "utf8");
const next = text.replace(/<!-- census:start -->[\s\S]*?<!-- census:end -->/, `<!-- census:start -->\n${lines.join("\n")}\n<!-- census:end -->`);
if (next === text && !text.includes("<!-- census:start -->")) throw new Error("README has no census block");
if (next !== text) writeFileSync("README.md", next);
console.log(next === text ? "README already matches the engine status" : "README census block rewritten");
