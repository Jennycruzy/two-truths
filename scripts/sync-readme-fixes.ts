// Rewrites the fixes table in README.md from src/data/upstream-fixes.json, the list the site reads too.
// Run: node scripts/sync-readme-fixes.ts
import { readFileSync, writeFileSync } from "node:fs";
import { readmeTable } from "../src/lib/upstream.ts";

const text = readFileSync("README.md", "utf8");
const next = text.replace(/<!-- fixes:start -->\n[\s\S]*?\n<!-- fixes:end -->/, `<!-- fixes:start -->\n${readmeTable()}\n<!-- fixes:end -->`);
if (next !== text) writeFileSync("README.md", next);
console.log(next === text ? "README already matches the list" : "README table rewritten");
