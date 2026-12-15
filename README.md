# Two Truths

[![CI](https://github.com/Jennycruzy/two-truths/actions/workflows/ci.yml/badge.svg)](https://github.com/Jennycruzy/two-truths/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Two Truths reads a docs site and finds the places where two pages give different answers to the same question, shown as a red card with both quotes word for word and a link to both live pages.

- **Netlify's own docs disagree**: Free-plan database backups are kept for [3 days on two pages and 7 days on a third](#found-in-netlifys-own-docs), and Real User Monitoring on the Personal plan is 24 hours on one page and [7 days on another](#found-in-netlifys-own-docs). Both were found by the engine and checked by hand on the live pages.
- **Fixes landed upstream**: [cloudflare-docs #36318](https://github.com/cloudflare/cloudflare-docs/pull/36318) and [posthog.com #23572](https://github.com/PostHog/posthog.com/pull/23572) are merged, and [clerk-docs #3554](https://github.com/clerk/clerk-docs/pull/3554) was accepted into Clerk's internal repo. [All twelve reports and their state.](#the-same-problem-in-other-companies-docs-and-the-fixes)
- **The census**: every docs site read so far, with its red and grey cards, facts and pages read, all written from the database. [The table.](#what-it-has-found)

**Live app:** https://twotruths-docs.netlify.app · [Play](https://twotruths-docs.netlify.app/app/play) · [Check a site](https://twotruths-docs.netlify.app/app/check) · [Census](https://twotruths-docs.netlify.app/app/census)

**Built on Netlify:** three AI models from Anthropic, OpenAI and Google vote through Netlify AI Gateway; every page, fact, vote and hand check is stored in Netlify Database.

## For judges, start here

Every item opens in a browser with no account and no key. None of them spends credits except the last one, which runs a real check.

| What you will see | Time | Open |
|---|---|---|
| Netlify's own docs giving two answers: Free-plan database backups kept 3 days on two pages, 7 days on a third. Both quotes word for word, three model votes, checked by hand | 30 s | [the card](https://twotruths-docs.netlify.app/app/site/docs.netlify.com/clash/1) · [as Markdown](https://twotruths-docs.netlify.app/app/site/docs.netlify.com/clash/1.md) |
| The second Netlify clash: Real User Monitoring on the Personal plan, 24 hours or 7 days | 30 s | [the card](https://twotruths-docs.netlify.app/app/site/docs.netlify.com/clash/183) |
| The two live Netlify pages themselves, to check the card against the source | 1 min | [Backup and recovery](https://docs.netlify.com/build/data-and-storage/netlify-database/backup-and-recovery/) · [Credit-based pricing plans](https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans/) |
| A fix the engine's findings led to, merged by the company that owns the docs | 20 s | [cloudflare-docs #36318](https://github.com/cloudflare/cloudflare-docs/pull/36318) · [posthog.com #23572](https://github.com/PostHog/posthog.com/pull/23572) |
| A finished live check replayed: every Netlify AI Gateway call in order (provider, model, what it was asked, its answer, its time) and the three-model vote on each pair | 20 s | [docs.e2b.dev, 27 gateway calls](https://twotruths-docs.netlify.app/app/check#live=2) |
| The three providers wired through Netlify AI Gateway, as the site sees them (no model is called) | 5 s | [/api/health/gateway](https://twotruths-docs.netlify.app/api/health/gateway) |
| The game: eight real pairs from the census, clash or not? | 2 min | [Play](https://twotruths-docs.netlify.app/app/play) |
| The census: 31 docs sites, every figure read from Netlify Database | 30 s | [Census](https://twotruths-docs.netlify.app/app/census) · [the same as JSON](https://twotruths-docs.netlify.app/api/engine/status) |
| Run a live check yourself: pick one of the two suggestions and watch the calls arrive | 30 s | [Check a site](https://twotruths-docs.netlify.app/app/check) (one per visitor every 10 minutes; within the wait it opens the latest saved run) |

### Every red card, with the fix sent upstream

The 9 red cards in the census, each confirmed by a person on the live pages. Each link opens the card with both quotes, the votes and the suggested wording.

| Company | What the pages disagree on | Card | Fix sent |
|---|---|---|---|
| Netlify | Free-plan database backups: 3 days or 7 days | [card](https://twotruths-docs.netlify.app/app/site/docs.netlify.com/clash/1) | Reported through Netlify's docs feedback form |
| Netlify | Real User Monitoring, Personal plan: 24 hours or 7 days | [card](https://twotruths-docs.netlify.app/app/site/docs.netlify.com/clash/183) | Reported through Netlify's docs feedback form |
| Cloudflare | R2 bucket limit per account: 1,000,000 or 100,000 | [card](https://twotruths-docs.netlify.app/app/site/developers.cloudflare.com/clash/292) | [cloudflare-docs #36345](https://github.com/cloudflare/cloudflare-docs/pull/36345) |
| Cloudflare | Durable Object storage: 1 GB or 10 GB | [card](https://twotruths-docs.netlify.app/app/site/developers.cloudflare.com/clash/338) | [cloudflare-docs #36344](https://github.com/cloudflare/cloudflare-docs/pull/36344) |
| Prisma | Databases per account on the Free plan: 5 or 50 | [card](https://twotruths-docs.netlify.app/app/site/www.prisma.io/clash/356) · [second page](https://twotruths-docs.netlify.app/app/site/www.prisma.io/clash/358) | [prisma/web #9106](https://github.com/prisma/web/pull/9106), approved |
| Clerk | Production Backend API rate: 100 a second or 2000 per 10 seconds | [card](https://twotruths-docs.netlify.app/app/site/clerk.com/clash/359) | [clerk-docs #3554](https://github.com/clerk/clerk-docs/pull/3554), accepted into Clerk's internal repo |
| Railway | Metrics retention: 30 or 90 days | [card](https://twotruths-docs.netlify.app/app/site/docs.railway.com/clash/266) | [Station feedback post](https://station.railway.com/feedback/pricing-page-and-docs-disagree-hobby-re-0e6e83ad) |
| PostHog | First paid event price: $0.000015 or $0.00005 | [card](https://twotruths-docs.netlify.app/app/site/posthog.com/clash/389) | [posthog.com #23572](https://github.com/PostHog/posthog.com/pull/23572), merged |

## Screenshots

Taken from the live site on 15 Dec 2026. Each one opens the page it shows.

**1. A live check and every Netlify AI Gateway call it made.** A visitor picked docs.e2b.dev: the app read 24 pages, the jury compared 9 pairs of facts with different numbers, and the check cost 1.30 credits in 27 gateway calls. Each row is one call: the provider, the model, what it was asked, its answer, the time and the tokens. [Open this run](https://twotruths-docs.netlify.app/app/check#live=2)

[![A finished live check of docs.e2b.dev: 24 of 24 chosen pages read, 126 facts, 9 pairs compared by the jury, 1.30 credits in 27 Netlify AI Gateway calls, with each call listed by provider, model, answer and time](docs/screenshot-ai-gateway-calls.png)](https://twotruths-docs.netlify.app/app/check#live=2)

**2. A red card in Netlify's own docs, with the three votes.** Free-plan database backups: two pages say 3 days, one says 7. All three quotes are word for word with links to the live pages; Claude, GPT and Gemini each voted "same fact, same scope, conflict"; a person checked the pages by hand; the card suggests the wording for either page. [Open this card](https://twotruths-docs.netlify.app/app/site/docs.netlify.com/clash/1)

[![The red card for Netlify Database backup retention: three quotes from three Netlify pages, the votes of Claude, GPT and Gemini, the four steps that decided it, and the suggested wording](docs/screenshot-red-card-votes.png)](https://twotruths-docs.netlify.app/app/site/docs.netlify.com/clash/1)

**3. The first screen.** The clash up front, the three-step path (play 8 rounds, open a real clash, check a docs site live), the merged upstream fixes, and the live figures from Netlify AI Gateway and Netlify Database in the strip at the top. [Open the site](https://twotruths-docs.netlify.app)

[![The landing page: Netlify's docs say 3 days. And 7. Two quoted pages side by side, the three-step path, and the Powered by Netlify AI Gateway and Netlify Database strip with live figures](docs/screenshot-landing.png)](https://twotruths-docs.netlify.app)


**Contents:** [For judges](#for-judges-start-here) · [Every red card](#every-red-card-with-the-fix-sent-upstream) · [Screenshots](#screenshots) · [What it has found](#what-it-has-found) · [Found in Netlify's docs](#found-in-netlifys-own-docs) · [Fixes](#the-same-problem-in-other-companies-docs-and-the-fixes) · [Check it in 60 seconds](#check-it-yourself-in-60-seconds) · [Live check](#live-check) · [Cards, desks and feeds](#cards-site-desks-and-feeds) · [How it works](#how-it-works) · [The red card rule](#the-red-card-rule) · [Answer key and jury](#answer-key-and-jury-choice) · [Gateway and Database](#how-it-uses-netlify-ai-gateway-and-netlify-database) · [Every Netlify part](#every-netlify-part-it-uses) · [Guarantees](#guarantees) · [Tests](#tests) · [Run it locally](#run-it-locally) · [Deploy your own](#deploy-your-own) · [Run the engine on a site](#run-the-engine-on-a-site) · [Privacy](#privacy) · [What we found building it](#what-we-found-building-it) · [Words we use](#words-we-use) · [License](#license) · [Limits](#limits)

## What it has found

<!-- census:start -->
**31 docs sites checked: 1,253 pages read, 8,485 facts extracted.** 23 of them are saved census editions with 9 red cards between them: 9 checked by hand against the live pages. 631 more pairs had different numbers but were ruled not the same fact (grey).

| Site | Red cards | Checked by hand | Grey cards | Facts | Pages read |
|---|---|---|---|---|---|
| [developers.cloudflare.com](https://twotruths-docs.netlify.app/app/site/developers.cloudflare.com) | 2 | 2 | 47 | 569 | 41 of 9,522 |
| [docs.netlify.com](https://twotruths-docs.netlify.app/app/site/docs.netlify.com) | 2 | 2 | 191 | 1,640 | all 450 |
| [www.prisma.io](https://twotruths-docs.netlify.app/app/site/www.prisma.io) | 2 | 2 | 0 | 89 | 26 of 734 |
| [clerk.com](https://twotruths-docs.netlify.app/app/site/clerk.com) | 1 | 1 | 0 | 29 | 27 of 2,738 |
| [docs.railway.com](https://twotruths-docs.netlify.app/app/site/docs.railway.com) | 1 | 1 | 17 | 275 | 32 of 313 |
| [posthog.com](https://twotruths-docs.netlify.app/app/site/posthog.com) | 1 | 1 | 6 | 141 | 27 of 2,813 |
| [appwrite.io](https://twotruths-docs.netlify.app/app/site/appwrite.io) | 0 | 0 | 9 | 339 | 25 of 771 |
| [bun.com](https://twotruths-docs.netlify.app/app/site/bun.com) | 0 | 0 | 0 | 30 | 25 of 1,391 |
| [docs.deno.com](https://twotruths-docs.netlify.app/app/site/docs.deno.com) | 0 | 0 | 19 | 169 | 25 of 795 |
| [docs.expo.dev](https://twotruths-docs.netlify.app/app/site/docs.expo.dev) | 0 | 0 | 7 | 135 | 25 of 2,009 |
| [docs.fly.io](https://twotruths-docs.netlify.app/app/site/docs.fly.io) | 0 | 0 | 40 | 419 | 25 of 948 |
| [docs.github.com](https://twotruths-docs.netlify.app/app/site/docs.github.com) | 0 | 0 | 14 | 409 | 28 of 113 |
| [docs.sentry.io](https://twotruths-docs.netlify.app/app/site/docs.sentry.io) | 0 | 0 | 17 | 360 | 25 of 11,180 |
| [docs.temporal.io](https://twotruths-docs.netlify.app/app/site/docs.temporal.io) | 0 | 0 | 11 | 96 | 26 of 145 |
| [neon.com](https://twotruths-docs.netlify.app/app/site/neon.com) | 0 | 0 | 129 | 623 | 52 of 1,148 |
| [platform.claude.com](https://twotruths-docs.netlify.app/app/site/platform.claude.com) | 0 | 0 | 27 | 170 | 25 of 5,714 |
| [render.com](https://twotruths-docs.netlify.app/app/site/render.com) | 0 | 0 | 40 | 811 | 25 of 246 |
| [resend.com](https://twotruths-docs.netlify.app/app/site/resend.com) | 0 | 0 | 7 | 134 | 25 of 430 |
| [supabase.com](https://twotruths-docs.netlify.app/app/site/supabase.com) | 0 | 0 | 0 | 149 | 25 of 3,272 |
| [trigger.dev](https://twotruths-docs.netlify.app/app/site/trigger.dev) | 0 | 0 | 15 | 121 | 25 of 454 |
| [upstash.com](https://twotruths-docs.netlify.app/app/site/upstash.com) | 0 | 0 | 9 | 61 | 25 of 1,533 |
| [vercel.com](https://twotruths-docs.netlify.app/app/site/vercel.com) | 0 | 0 | 25 | 536 | 25 of 2,633 |
| [www.inngest.com](https://twotruths-docs.netlify.app/app/site/www.inngest.com) | 0 | 0 | 1 | 120 | 25 of 383 |

Netlify's docs were read in full: 450 pages, and the filter kept 148,208 of 2,677,957 characters (1 in 18).
<!-- census:end -->

The last column is pages read of pages the site's docs list. A site too big to read in full is read by plan, and its row on the census page says so: the docs pages whose address mentions pricing, limits, quotas and the like, up to a cap for each site, plus the pages of any clash already known for that company. Every red card stays marked as waiting until a person has opened both live pages. The table is written from the engine status by `scripts/sync-readme-census.ts`.

How it does on the answer key of known clashes (replayed from recorded model answers, no model called):

| | Result |
|---|---|
| Clashes found by the pair stage | 14 of 14 in scope |
| Clashes red after the jury | 11 of 14 in scope |
| Look-alike pairs raised as false alarms | 0 of 10, at both stages |

The numbers on the live check page are read from the database when the page loads. `/api/engine/status` gives the same numbers as JSON.

## Found in Netlify's own docs

Both were found by the engine and then checked by hand on the live pages.

**1. Free-plan database backups: 3 days or 7 days.** Two pages say 3 days and one says 7.

- [Backup and recovery](https://docs.netlify.com/build/data-and-storage/netlify-database/backup-and-recovery/), table row: `Free | 3 days | Backup of the most recently published deploy only` (column "On-schedule backup retention")
- [Billing, limits, and compliance](https://docs.netlify.com/build/data-and-storage/netlify-database/billing-and-usage/), table row: `On-schedule backup retention | 3 days | 7 days | 30 days | 30 days` (column "Free")
- [Credit-based pricing plans](https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans/), Free column: `3 databases, 20 active branches, 7-day backup retention`

**2. Real User Monitoring on the Personal plan: 24 hours or 7 days.** It was found on the engine's first full run of the Netlify docs.

- [Credit-based pricing plans](https://docs.netlify.com/manage/billing/billing-for-credit-based-plans/credit-based-pricing-plans/), Limits table, row "Real user monitoring": `Available for past 24 hours` (Personal)
- [Real User Monitoring](https://docs.netlify.com/manage/monitoring/real-user-monitoring/): `if you have a Personal Credit-based pricing plan, then you get 7 days of Real User Monitoring.`

![A red card for Real User Monitoring on the Personal plan: 24 hours on one page, 7 days on another](docs/red-card-rum.png)

The engine also raised two Pro-plan credit pairs ("options from 5,000 to 20,000" against "3,000", and "up to 20,000" against "15,000"). Reading them by hand showed a base amount beside a list of upgrade options, not a clash. They are the reason for the range rule below.

## The same problem in other companies' docs, and the fixes

While building the answer key we reported contradictions we found in public docs. These are the public fixes, with their state when this README was written.

<!-- fixes:start -->
| Where | What the pages disagreed on | Fix | State |
|---|---|---|---|
| Cloudflare Sandbox docs | Workers Paid subrequests: 1,000 on the Sandbox limits page, 10,000 on the Workers limits page | [cloudflare-docs #36318](https://github.com/cloudflare/cloudflare-docs/pull/36318) | Merged 11 Dec, approved |
| Cloudflare Workflows and Agents docs | Worker size: 3 MB (and 10 MB) on the Workflows pages, 64 MiB on the Workers limits page | [cloudflare-docs #36317](https://github.com/cloudflare/cloudflare-docs/pull/36317) | Approved |
| Prisma, Vercel guide | Free plan databases: 5 in a tip, 50 further down the same page | [prisma/web #9106](https://github.com/prisma/web/pull/9106) | Approved |
| Cloudflare Durable Objects | A footnote says 1 GB of SQLite storage, the limits page says 10 GB | [cloudflare-docs #36344](https://github.com/cloudflare/cloudflare-docs/pull/36344) | Open, review requested |
| Cloudflare R2 | Default bucket limit: 1,000,000 in the TooManyBuckets error, 100,000 on the limits page | [cloudflare-docs #36345](https://github.com/cloudflare/cloudflare-docs/pull/36345) | Open, review requested |
| Cloudflare Workers pricing | Vectorize on Workers Free: the pricing page says paid only, the Vectorize pricing page says Free and Paid | [cloudflare-docs #36346](https://github.com/cloudflare/cloudflare-docs/pull/36346) | Open, review requested |
| Clerk CLI migration guide | Production Backend API rate: 100 per second in the guide, 2000 per 10 seconds on the limits page | [clerk-docs #3554](https://github.com/clerk/clerk-docs/pull/3554) | Accepted into Clerk's internal repo, waiting for review |
| Temporal Cloud | Retention: 30-90 days in the comparison table, 1 to 90 days on the limits page | [documentation #5959](https://github.com/temporalio/documentation/pull/5959) | Open |
| PostHog | First paid event price: $0.000015 on the start page, $0.00005 on the pricing page | [posthog.com #23572](https://github.com/PostHog/posthog.com/pull/23572) | Merged 14 Dec |
| Fly.io, Elixir Heroku guide | Prices and totals in the migration guide against the pricing page | [superfly/docs #2734](https://github.com/superfly/docs/pull/2734) | Open |
| Railway (no public docs repo) | Hobby replicas: 5 on the pricing card, 6 in the plan table; metrics retention: 30 against 90 days | [Station feedback post](https://station.railway.com/feedback/pricing-page-and-docs-disagree-hobby-re-0e6e83ad) | Reported |
| Netlify (no public docs repo) | The backup clash above | Docs feedback form and a community forum post | Reported |
<!-- fixes:end -->

These contradictions, plus the two Netlify ones, are the answer key the engine is tested on.

## Check it yourself in 60 seconds

No keys and no account.

1. Open the [check page](https://twotruths-docs.netlify.app/app/check) and the first red card.
2. Open the two linked Netlify pages. One says 3 days for Free-plan database backups, the other says 7.
3. Open [cloudflare-docs #36318](https://github.com/cloudflare/cloudflare-docs/pull/36318) and see the merged fix for a clash the engine's answer key holds.

## Live check

On the [check page](https://twotruths-docs.netlify.app/app/check) a visitor pastes a docs site address (or picks one of two suggestions that are known to reach a vote) and a capped check runs now.

- It lists the site's pages from `llms.txt` and the sitemap, picks at most 24, the ones whose address mentions pricing, limits, quotas, plans and the like first, and reads them with the same fetcher rules as every other check (robots.txt, same site only, no private addresses).
- The page shows progress as it happens ("docs.example.com: 12 of 24 chosen pages read · 140 facts", then "· 3 pairs compared by the jury" when it ends) and every call to Netlify AI Gateway as it is made: the provider, the model, what it was asked, its answer and how long it took. Fact reading goes to Anthropic; each pair is voted on by three models from Anthropic, OpenAI and Google. A model that does not answer is asked once more; if it still fails, the row says who did not answer and the other two decide.
- The result is saved as an edition with its own address, `/app/site/{domain}`, listed with its red and grey cards and the pages that were not read.
- A suggestion always runs a fresh check. A typed address that was checked live in the last 24 hours (and every census edition) opens as it is instead of being checked again.
- A visitor inside the 10-minute wait is never turned away with a bare refusal: the site's latest saved run opens with its whole stream and votes, with a countdown to the next fresh check, and the suggestions show the time left.
- **Limits, all in code** (`src/lib/livecheck.ts`): 15 credits at most per check; 45 credits a day across all visitors; 60 credits in total for all live checks together (`LIVE_TOTAL_CAP_CREDITS` sets this one); one check per visitor every 10 minutes (counted by a salted hash of the address); at most two checks at once. When a cap is reached the page says new checks are paused and every saved edition still opens. No model call is made at all unless `AI_CALLS_ENABLED=1` is set.
- **Credits** are tokens times each model's published price times 180 per dollar, from the call ledger. Checked against Netlify's AI inference bill on 14 Dec: the ledger said 414 credits and the bill said 422 (Claude Haiku 265.1 against 265.1, GPT nano 37.4 against 37.4); the gap was Gemini's thinking tokens, which are now counted as output.
- **Measured on the deploy preview** (three providers voted in both): a first check of docs.together.ai took 48 s, 37 gateway calls and 3.91 credits; a cached re-check of the same site took 10 s, 9 calls and 0.57 credits.
- **Measured on production**, the two suggestions: docs.e2b.dev read 24 of 24 chosen pages, the jury compared 9 pairs (0 real clashes) in 27 gateway calls for 1.30 credits; docs.together.ai, with cached answers, compared 3 pairs in 6 calls for 0.39 credits. Each run stays open at `/app/check#live={id}`.

## Share images and the first screen

- Every page has Open Graph and Twitter image meta. The landing (`/og/home.png`, with the Netlify hook), the game (`/og/play.png`) and a finished game (`/og/result/6of8.png`, the score and the hook) have pictures drawn from plain text and the stored landing card; each card page has its own, drawn from the stored card with its two numbers (`/og/card/{site}/{id}.png`), and each site page has one with its domain, its red-card count and its headline clash (`/og/site/{domain}.png`). The CDN keeps them. They are drawn from plain text with satori and sharp: no model is called.
- The landing's first screen has the clash, the three-step path (play 8 rounds, open a real clash, check a docs site live) and one row of proof read from the fix tracker (merged, accepted elsewhere, reported). The census opens with the same row, larger.

## Cards, site desks and feeds

Every card has its own address, and every site has a desk. These are the production addresses; the same paths work on any deploy.

| What | Address |
|---|---|
| A clash card: both quotes word for word with links, the three votes, hand-check status, fix wording | `https://twotruths-docs.netlify.app/app/site/{domain}/clash/{id}` (the ids are on the desk below and in the JSON) |
| The same card as Markdown | `https://twotruths-docs.netlify.app/app/site/{domain}/clash/{id}.md` |
| A site desk: last scan, every card (red first, grey folded), pages read and not read with reasons, past runs | [https://twotruths-docs.netlify.app/app/site/docs.netlify.com](https://twotruths-docs.netlify.app/app/site/docs.netlify.com) |
| RSS feed of a site's red cards | [https://twotruths-docs.netlify.app/app/site/docs.netlify.com/feed.xml](https://twotruths-docs.netlify.app/app/site/docs.netlify.com/feed.xml) |
| Clashes as JSON (hand-checked or 3-of-3 reds; `all=1` for every card; at most 100 a page; 60 requests a minute per caller) | [https://twotruths-docs.netlify.app/api/clashes?site=docs.netlify.com](https://twotruths-docs.netlify.app/api/clashes?site=docs.netlify.com) |
| `llms.txt` for this site | [https://twotruths-docs.netlify.app/llms.txt](https://twotruths-docs.netlify.app/llms.txt) |
| Fixes reported upstream, with live state | [https://twotruths-docs.netlify.app/app/check#fix-tracker](https://twotruths-docs.netlify.app/app/check#fix-tracker) |

On a card, **Not a clash?** records one report per reader (counted by a salted one-way hash of the address, never the address); two reports from different readers hide the card until a person has looked again. **Track a fix** takes a link to a GitHub pull request or issue (github.com only); it is stored and shown only after a person approves it. A scheduled function reads the state, review decision and merge date of every tracked pull request or issue from GitHub's public API every 6 hours, with no token, using the ETag of the last answer so an unchanged answer costs nothing against GitHub's limit. The list of upstream fixes above lives in `src/data/upstream-fixes.json`; the README table and the site both read it (`node scripts/sync-readme-fixes.ts` rewrites the table).

## How it works

```mermaid
flowchart LR
  A[Fetch pages<br/>llms.txt + sitemap] --> B[Filter<br/>keep sentences with a number]
  B --> C[Extract facts<br/>model, strict JSON]
  C --> V{Quote on the page,<br/>word for word?}
  V -- no --> X[Dropped]
  V -- yes --> D[Pair<br/>same thing, different value]
  D --> R{Value inside a stated<br/>range or option list?}
  R -- yes --> G[Grey]
  R -- no --> J[Jury<br/>3 models vote]
  J -- 2 or 3 say conflict --> RED[Red card]
  J -- fewer --> G
  RED --> H[Hand check<br/>a person]
```

| Step | Who decides | What they decide |
|---|---|---|
| Read the page | Code | Which pages exist, which can be read, and why one cannot (robots, 404, HTML only) |
| Keep a sentence | Code | Only text with a number beside a unit, a price or a limit word goes on |
| Pull out a fact | A model | Subject, attribute, scope, value, unit and the quote |
| Accept the fact | Code | The quote must be on the page word for word, and the value must be in the quote |
| Pair two facts | Code | Same thing in the same scope, units converted, values compared |
| Range or option list | Code | A value inside "from 5,000 to 20,000" is not a contradiction of it |
| Same fact, same scope, conflict | Three models | Each votes; two of three is enough |
| Wording to make the pages agree | A model | One replacement sentence for the side fewer pages agree with |
| Confirm a red card | A person | Checks the live pages; only then is a saved red card "checked by hand" |

## The red card rule

A pair is red only when all of this holds:

1. Both quotes are on their pages word for word (code).
2. The values differ after unit conversion (code).
3. At least two of three models say `same_fact`, `same_scope` and `conflict`. Three of three is marked strong. Anything else is grey.

How false alarms are kept out:

- **Verbatim check.** A fact whose quote is not on the page, or whose value is not in its quote, is dropped before pairing.
- **Range and option rule (`src/core/within.ts`).** A value inside a stated range, or inside an "up to" ceiling that is a list of options, is grey with no model asked. Code finds the fact's own number in its quote and reads the words right around it: "up to N" written just before it, or the fact's own range. A range, ceiling or option word in another sentence, cell or part of the quote never counts, so "Free: up to 100 projects, select any" and "Configuration options: the request body is up to 100 MB" are not lists. "Up to 100" against "50" goes to the jury unless an option word stands within three words before the ceiling. Year pairs (`2019-2025`) and ISO dates are dates, not ranges.
- **Two of three.** One model alone cannot make a red card.
- **Hand check.** On a saved edition a red card reads "awaiting hand check" until a person confirms it through a token-guarded route, and a person can rule a pair out (it then shows as grey with their note). A check is keyed by site and, for each side, the page, the verified quote, the place of the fact's own number in the quote, and that number with its unit: never by model wording. It survives a re-read, is kept when its clash is gone, and an ambiguous one is marked rather than guessed. Details, the key and the commands are in [docs/hand-checks.md](docs/hand-checks.md).

## Answer key and jury choice

`tests/fixtures/answer-key` holds the real text of 29 pages behind 16 contradictions found by hand in public docs (13 on live pages, 3 fixed after we reported them and kept as web-archive copies from before the fix), plus 10 look-alike pairs that are not contradictions (different plans, different products, "up to" against an exact number). The models' real answers were recorded once through a deploy preview and are replayed offline, so `npm test` makes no model call and prints the numbers. Two of the 16 are out of scope (a wording-only difference with no number, and a price that needs arithmetic), so the in-scope total is 14.

| Stage | Clashes found (in scope) | False alarms |
|---|---|---|
| Pair stage (strict, loose and candidate) | 14 of 14 | 0 of 10 |
| Red cards (two of three models agree) | 11 of 14 | 0 of 10 |

The three clashes that stay grey are the Cloudflare Worker size limit (the models judge the two figures to be different measures), the Railway Hobby replica count, and the Temporal retention range. Of the 76 pairs the key produces, 1 goes to grey by the range rule and the jury makes 17 red; 3 of the 17 match no entry in the key (the same SMTP pair twice, and the Netlify retention pair, which is a real clash).

Jury choice, measured on the recorded key (red recall out of 14, false-alarm reds out of 10):

| Jury | Red recall | False-alarm reds | Cost a pair |
|---|---|---|---|
| Claude Haiku 5.5 + GPT-5.4 nano + Gemini 3.5 Flash-Lite (first jury) | 9 of 14 | 0 of 10 | about $0.0008 |
| Claude Sonnet 5.5 + GPT-5.4 mini + Gemini 3.8 Flash (strong trio) | 10 of 14 | 0 of 10 | about $0.0060 |
| Cheap trio, then the strong trio on pairs it split on (escalation) | 10 of 14 | 0 of 10 | $0.0008, plus $0.0060 on split pairs |
| Gemini 3.8 Flash alone | 13 of 14 | 0 of 10, but 4 reds the key does not name, 2 of them look false | about $0.0005 |
| **Claude Haiku 5.5 + GPT-5.4 nano + Gemini 3.8 Flash (used)** | **11 of 14** | **0 of 10** | **about $0.0010** |

The stronger trio did not beat the chosen mix, so the engine runs the cheap one. The stronger jury (`STRONG_MEMBERS`, in `src/core/jury.ts`) is off by default and on per run: a run started with `strong: true` asks it about pairs the cheap jury split on, and a later run without it removes those escalation votes from the pair.

## How it uses Netlify AI Gateway and Netlify Database

| Job | Model | Provider |
|---|---|---|
| Extract facts from a snippet | Claude Haiku 5.5 | Anthropic, through the gateway |
| Jury seat 1 | Claude Haiku 5.5 | Anthropic |
| Jury seat 2 | GPT-5.4 nano | OpenAI |
| Jury seat 3 | Gemini 3.8 Flash | Google |
| Fix wording for a red card | Claude Haiku 5.5 | Anthropic |

Every call goes through Netlify AI Gateway with the gateway's own environment keys. Every answer is cached by page hash, snippet hash and model (extraction) or by the pair's content and model (jury), so the same text is never asked twice. $1 of model use is 180 credits.

Netlify Database holds everything the pages show:

| Table | What it stores |
|---|---|
| `sites`, `pages`, `snippets` | The site, each page with its hash and read status, and the filtered snippets |
| `facts` | Each verified fact with its quote, offset and normalised value |
| `pairs`, `votes`, `clashes` | Pairs of facts, each model's vote with its tokens, and the red or grey verdict with fix wording |
| `hand_checks`, `hand_check_conflicts` | A person's check of a pair, keyed by site and, for each side, page, quote, number position and number; checks set aside because they disagreed |
| `scans`, `runs`, `model_calls` | Scan totals, one row per stage run, and the token cost log |
| `model_cache` | Cached model answers |
| `featured` | The three quotes on the landing page |
| `live_checks`, `live_events`, `budget` | A visitor's live check, the Netlify AI Gateway calls it made in order, and the credits spent each day |
| `plays`, `game_results` | The game: one row per answered round, and one row per finished game (the score as a share of the rounds, nothing about the player) |
| `flags`, `fixes` | "Not a clash?" reports (one per caller hash, closed when a person re-checks) and tracked fixes: reader links waiting for approval, and the upstream list with state, review decision and merge date from GitHub |
| `rate_limits` | Request counts per caller: a one-way hash salted with `RATE_SALT` and the date, deleted within two hours (with no salt set, one shared count and no hash) |
| `status_cache` | The public status, worked out about once a minute |
| `import_map`, `import_batches`, `import_locks`, `import_page_swaps` | Bookkeeping for [copying an edition](docs/copying-editions.md) from one deployment to another |

Migrations are in `netlify/database/migrations`. In our own testing, each pull request ran against its own Netlify Database branch, so changes to the schema and the data were tried before reaching production.

## Every Netlify part it uses

| Netlify part | What it does here | Where |
|---|---|---|
| AI Gateway | Every model call: fact reading (Anthropic) and the three-seat jury (Anthropic, OpenAI, Google). The gateway injects each provider's key and base URL; the app holds no provider key | [`src/lib/gateway.ts`](src/lib/gateway.ts), [`src/lib/extract.ts`](src/lib/extract.ts), [`src/core/jury.ts`](src/core/jury.ts) |
| Netlify Database | Every page, fact, pair, vote, card, hand check, live-check event and credit figure; 35 migrations | [`netlify/database/migrations`](netlify/database/migrations), [`src/lib/db.ts`](src/lib/db.ts), [`src/lib/store.ts`](src/lib/store.ts) |
| Database branches | Each pull request ran on its own database branch, so schema changes were tried on a copy before production | [Deploy your own](#deploy-your-own) |
| Background Functions | An engine stage or a visitor's live check runs up to 15 minutes after the request has answered | [`netlify/functions/engine-run-background.mts`](netlify/functions/engine-run-background.mts), [`netlify/functions/live-check-background.mts`](netlify/functions/live-check-background.mts) |
| Scheduled Functions | Every 6 hours: the state of each upstream fix from GitHub, and a fresh read of the three Netlify pages on the landing card | [`netlify/functions/fix-tracker.mts`](netlify/functions/fix-tracker.mts), [`netlify/functions/landing-refresh.mts`](netlify/functions/landing-refresh.mts) |
| Functions (Astro adapter) | Every page is drawn from the database on request; the share images are drawn on request and kept by the CDN | [`src/pages`](src/pages), [`src/lib/og.ts`](src/lib/og.ts) |
| Deploy contexts and build rules | Model calls only where `AI_CALLS_ENABLED=1`; production builds only where `ALLOW_PROD_BUILD=1`, since each build uses credits | [`netlify.toml`](netlify.toml), [`src/lib/gateway.ts`](src/lib/gateway.ts) |

## Guarantees

Each row names the code and the test. The longer ones have a document.

| Guarantee | Where | Test |
|---|---|---|
| A fact is kept only if its quote is on the page word for word | `src/core/facts.ts`, `src/core/text.ts` | `tests/facts.test.ts`, `tests/text.test.ts` |
| No number on the landing card is typed by hand | `src/lib/landing.ts` | `tests/landing.test.ts` |
| A red card needs two of three models | `src/core/jury.ts` (`decide`) | `tests/jury.test.ts`, `tests/answer-key.test.ts` |
| A range or option list is never turned into a clash by code | `src/core/within.ts`, `src/core/units.ts`, `src/core/pair.ts` | `tests/within.test.ts`, `tests/pair.test.ts` |
| Only a person sets "checked by hand"; the check is keyed by page, quote, number position and number, never by model wording ([detail](docs/hand-checks.md)) | `src/pages/api/engine/hand-check.ts`, `src/lib/store.ts` | `tests/handcheck-keys.test.ts`, `tests/own-number.test.ts` |
| Admin routes answer only the engine token, checked in constant time | `src/lib/token.ts`, `src/pages/api/engine` | `tests/token.test.ts`, `tests/routes.test.ts` |
| The public status route is paged to 100, limited per caller and cached for about a minute | `src/pages/api/engine/status.ts`, `src/lib/status.ts` | `tests/routes.test.ts`, `tests/status.test.ts` |
| The fetcher reads public addresses on the same site only, refuses private and IPv6-wrapped ones, and follows redirects by hand | `src/lib/fetcher.ts` | `tests/fetcher.test.ts` |
| Page views read the database only; the landing refresh runs every 6 hours, renews a good read after 20 hours and after failed reads waits 1, 2, 4, 8 then 12 hours, meeting each wait at the next 6-hour tick, so the stored card is never blank | `src/lib/landing.ts`, `netlify/functions/landing-refresh.mts` | `tests/landing.test.ts`, `tests/landing-function.test.ts` |
| Copying an edition matches rows by what they are, keeps a half copy invisible and changes nothing the second time ([detail](docs/copying-editions.md)) | `src/lib/transfer.ts`, `scripts/copy-edition.ts` | `tests/copy-edition.test.ts`, `tests/hidden-rows.test.ts` |
| A model with no price is refused before any call is paid for, so cost never reads as zero | `src/lib/extract.ts`, `src/lib/engine.ts` | `tests/extract.test.ts`, `tests/hardening.test.ts` |
| Pairing, recording and the jury stop at the run's deadline and carry on from where they stopped, even when one bucket alone is bigger than a run's budget. Measured on the shared two-CPU box: 5,000 facts pair in about 3 s, 20,000 in about 55 s | `src/core/pair.ts`, `src/lib/engine.ts` | `tests/pair.test.ts`, `tests/hardening.test.ts` |
| Red cards that share one fact row and agree on the other side's value are one card | `src/lib/clash-view.ts` | `tests/clash-view.test.ts` |
| The votes on file for a pair are exactly the votes behind its verdict | `src/lib/store.ts` (`saveVotes`) | `tests/store.test.ts`, `tests/engine.test.ts` |
| A fix suggestion changes only the fact's own number, at its own place in the quote | `src/lib/clash-view.ts`, `src/core/position.ts` | `tests/fix-wording-cards.test.ts` |
| No model is called unless `AI_CALLS_ENABLED=1`, and a live check stops at its caps | `src/lib/gateway.ts`, `src/lib/livecheck.ts` | `tests/ai-freeze.test.ts`, `tests/livecheck.test.ts` |

## Tests

The suite is 67 test files and about 1,080 tests (Vitest). It needs no network, no keys and no model call: the database is an in-memory Postgres (PGlite) started inside the test, pages come from fixtures, and model answers are replayed from recordings.

What it covers:

- **The engine**: filtering, quote verification, units, pairing, the range rule, the jury vote, the hand-check keys, the deadline and resume behaviour.
- **The answer key** (`tests/answer-key.test.ts`, fixtures in `tests/fixtures/answer-key`): the real text of 29 public docs pages behind 16 known contradictions and 10 look-alike pairs, with recorded model answers. It prints the figures in the table above (14 of 14 found by the pair stage, 11 of 14 red, 0 of 10 false alarms), so a change to a prompt or a rule that moves them fails the build.
- **A recorded census sample** (`tests/fixtures/census-cards.json`, 348 real cards): every suggested fix line is checked against its quotes, and the game never deals a translated page.
- **The app**: every route's guard (token, same-origin, rate limit), the live check's caps and wait, the copy between deployments, the pages' wording and numbers, the game, the share images.

```sh
npm test                                   # the whole suite
npx vitest run tests/jury.test.ts          # one file
npx vitest run -t "range"                  # tests whose name contains "range"
npm run test:small                         # one worker, one file at a time, for a small machine
npx tsc --noEmit                           # types
```

How long it takes: the full suite took about 13 minutes on a shared 2-CPU machine with 8 GB of memory (Node 24.24, npm 11.19), and most of that is tests that start an in-memory database. On a 2-CPU, 2 GB machine the default run (one worker process per test file, several at once) can run out of memory and stall; use `npm run test:small` there, or run a subset of files. A fresh clone of the public repository, set up exactly as in [Run it locally](#run-it-locally), passed all 1,080 tests in about 9 minutes on a 2-CPU, 8 GB machine (Node 22.23, npm 10.9; `npm ci` 16 s, build 17 s). `npm run test:small` (one worker, one file at a time) passed every test in 12 minutes 38 seconds on the shared machine, and `/usr/bin/time -v` measured a peak of about 1.4 GB for the largest process, so it should fit in 2 GB but it has not been run on a 2 GB machine; if it does not fit there, run the files that start no database, for example `npx vitest run tests/jury.test.ts tests/pair.test.ts tests/within.test.ts tests/units.test.ts tests/text.test.ts`. CI runs the typecheck and the full suite on every push and pull request (`.github/workflows/ci.yml`).

## Privacy

No account and no personal data. The app stores the docs pages it reads and the facts pulled from them. To limit requests to the data routes we count them per caller: a one-way hash of the address (salted with a secret and different each day) and the number of requests in the current minute. These counts are deleted within two hours. A card report is counted under the same kind of hash without the date, so one reader counts once and cannot report again after midnight, and a live check keeps its hash for the ten-minute wait; for an IPv6 address only the first 64 bits are used. The address itself is never stored. A finished game stores its score as a share of its rounds and nothing else. Company names appear as text only; quotes are short, word for word, and link to the live page.

## Run it locally

You need **Node 24** (an `.nvmrc` is included; Node 22.18 or newer also works) and **npm 10 or newer** (`engines` in `package.json`). Nothing else: no keys, no account, no database server.

```sh
git clone https://github.com/Jennycruzy/two-truths.git
cd two-truths
nvm use            # or any Node 24
npm ci             # about 30 s; no install scripts need approval except esbuild's, which package.json allows
npm test           # the full suite; see Tests for how long it takes and what to do on a small machine
npx tsc --noEmit   # types
npm run build      # about 15 s; writes dist/
```

`npm ci` may print deprecation notices from packages deep in the dev tools and an `npm audit` count; neither affects the build.

**The dev server**

```sh
npm run dev        # http://localhost:4321
```

The dev server runs the Netlify adapter's emulation, which includes a real local Postgres (kept in `.netlify/db`, ignored by git). The first start takes 10 to 20 s, and the first request that touches the database after a start can fail while the database wakes: reload once. A new database is empty, so create the tables first, with the Netlify CLI from a second terminal while the dev server runs:

```sh
npx netlify-cli database migrations apply   # applies netlify/database/migrations to the local database
```

Without the tables, pages still load and show their empty state, and the data routes answer `500` with `{"ok":false,...}` instead of crashing. With the tables but no data, every page shows "no sites yet" figures. To fill it with the real editions, copy them from a deployment of your own (see [Deploy your own](#deploy-your-own)); the copy needs the engine token of both sides and makes no model call:

```sh
PROBE_TOKEN=local-dev-token npm run dev        # start the dev server with an engine token of your choice
FROM_TOKEN=<token of the source> TO_TOKEN=local-dev-token \
  node scripts/copy-edition.ts --from https://<source deployment> --to http://localhost:4321
```

Without a deployment of your own, everything the live site shows is readable with no token: `/api/engine/status`, `/api/clashes?site={domain}` (`all=1` for every card), each card as Markdown (`.md`) and each site's RSS feed; the answer-key figures are reproduced offline by `npm test`.

Model calls are off locally (`AI_CALLS_ENABLED` is unset) and the gateway keys are not set, so the live check shows its paused state and nothing can spend credits. The dev log may print an error about the Edge Functions dev server (Deno); the app uses no edge functions and the pages are not affected.

To record the answers again for a changed filter or prompt: `DEPLOY_URL=https://<preview> PROBE_TOKEN=... node scripts/record-fixtures.ts`, then `node scripts/record-jury.ts`. To compare jury setups offline: `node scripts/compare-jury.ts`.

## Deploy your own

1. **Fork** this repository.
2. **Create a Netlify site from the fork** (Add new project, Import from Git). The site must be on a **credit-based plan** (Free, Personal or Pro): AI Gateway and Netlify Database are available only there. The build settings come from `netlify.toml` (`npm run build`, publish `dist`, Node 24).
3. **Netlify Database.** It needs no setup beyond the plan: the migrations in `netlify/database/migrations` are applied by Netlify when it builds a deploy from your Git repository (a production deploy right before it is published, a deploy preview right before it is available, each preview on its own database branch). Deploy from Git rather than by uploading a build. To apply them by hand, see Manual migrations in the Netlify Database docs.
4. **Production builds are off by default.** `netlify.toml` skips a production build unless `ALLOW_PROD_BUILD=1` is set (each production build uses credits). Set that variable, or delete the `ignore` line, before you expect the main branch to deploy. Deploy previews always build.
5. **Set the environment variables** below (Site configuration, Environment variables). Mark the secret ones as secret.
6. **Push.** A push to the connected branch builds and deploys. Open the site, then `https://<your-site>/api/engine/status` should answer with JSON.

| Variable | What it does | Default | Secret |
|---|---|---|---|
| `PROBE_TOKEN` | The engine token: every admin route (`/api/engine/run`, hand checks, copy, reader reports) and `scripts/copy-edition.ts` need it in the `x-probe-token` header. Without it every admin route answers 401, and the run route (which always answers `202`) does no work. | none | yes |
| `RATE_SALT` | Salt for the one-way hash that counts requests, card reports and live checks per caller. | none (one shared count and no hash) | yes |
| `AI_CALLS_ENABLED` | `1` allows model calls through the gateway (extraction, jury, live checks). Anything else and no model is called. | unset (off) | no |
| `LIVE_TOTAL_CAP_CREDITS` | Credits all live checks together may spend before new ones are paused. | 60 | no |
| `LIVE_PAGE_CAP` | Pages a (non-census) engine crawl reads. | 60 | no |
| `COPY_MAX_ROWS` | Rows per request in `scripts/copy-edition.ts`; read by the script on your machine, not by the site. | 800 | no |
| `ALLOW_PROD_BUILD` | `1` lets a production build run (see `netlify.toml`). | unset (skipped) | no |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` | Set by Netlify AI Gateway in functions; the engine reads them. Do not set your own unless you mean to bypass the gateway. | gateway-injected | yes |
| `OPENAI_API_KEY`, `OPENAI_BASE_URL` | The same, for the GPT jury seat. | gateway-injected | yes |
| `GEMINI_API_KEY`, `GOOGLE_GEMINI_BASE_URL` | The same, for the Gemini jury seat. | gateway-injected | yes |
| `URL`, `DEPLOY_PRIME_URL`, `DEPLOY_URL` | Set by Netlify: the site's address and this deploy's addresses. The same-origin check on form posts accepts exactly these origins; the fetcher's user agent names `URL`. | platform-set | no |

Model prices are in `PRICES_PER_MILLION` (`src/lib/extract.ts`); a model with no price is refused before any call. The scheduled functions (`fix-tracker`, `landing-refresh`) run every 6 hours on a deployed site.

## Run the engine on a site

The engine is a set of stages you start with one authenticated request each. Every stage returns `202` at once and works in the background (up to 13 minutes); read its progress from the public status route. Set these once:

```sh
export BASE=https://<your-site>           # your deployment, or http://localhost:4321 with the dev server
export PROBE_TOKEN=<your engine token>    # the same value the site has
run() { curl -s -o /dev/null -w "%{http_code}\n" -X POST "$BASE/api/engine/run" \
  -H "x-probe-token: $PROBE_TOKEN" -H "content-type: application/json" -d "$1"; }
```

| Stage | Command | Calls a model | Cost |
|---|---|---|---|
| Crawl: list the pages from `llms.txt` and the sitemap and read them | `run '{"stage":"crawl","domain":"docs.example.com","census":true}'` (a capped plan for a big site: add `"cap":40,"prefix":"/docs","label":"pricing, limits and quotas pages"`) | no | 0 credits |
| Extract: pull facts out of the pages | `run '{"stage":"extract","domain":"docs.example.com","budgetUsd":0.3}'` | yes, Claude Haiku 5.5 (needs `AI_CALLS_ENABLED=1`) | stops at `budgetUsd` ($0.30 is 54 credits, the default); see below |
| Pair: line up facts about the same thing | `run '{"stage":"pair","domain":"docs.example.com"}'` | no | 0 credits |
| Dated pages: set aside blog posts and changelog entries | `run '{"stage":"dated","domain":"docs.example.com"}'` | no | 0 credits |
| Jury: three models vote on each pair | `run '{"stage":"jury","domain":"docs.example.com","budgetUsd":0.3,"limit":60}'` | yes, three providers | about 0.18 credits a pair ($0.0010); stops at `budgetUsd` |
| Fix tracker: read the state of the tracked pull requests | `run '{"stage":"fixes"}'` | no | 0 credits |
| Landing card: refresh the three quotes | `run '{"stage":"landing"}'` | no | 0 credits |

The cost of the whole census so far, 31 sites, was 444 credits ($2.47) from the call ledger, about 14 credits a site; reading facts with Claude Haiku was about two thirds of it and the jury most of the rest. Every answer is cached, so running a stage again on the same pages costs nothing. A run that ends early (a deadline or `budgetUsd`) is continued by running the stage again.

**Read the result** (public, no token, limited per caller):

```sh
curl -s "$BASE/api/engine/status" | head -c 600                           # sites, totals, model cost
curl -s "$BASE/api/engine/status?site=docs.example.com&clashes=1"         # one site's cards, at most 100 a page
```

**Confirm or rule out a red card** (a person, after opening both live pages; see [docs/hand-checks.md](docs/hand-checks.md)):

```sh
curl -s -X POST "$BASE/api/engine/hand-check" -H "x-probe-token: $PROBE_TOKEN" -H "content-type: application/json" \
  -d '{"clash": 12, "action": "confirm"}'
curl -s -X POST "$BASE/api/engine/hand-check" -H "x-probe-token: $PROBE_TOKEN" -H "content-type: application/json" \
  -d '{"clash": 12, "action": "not_clash", "note": "different plans"}'
curl -s "$BASE/api/engine/hand-checks" -H "x-probe-token: $PROBE_TOKEN"   # counts: checks and set-aside ones
```

A card ruled `not_clash` is grey from then on and can no longer be confirmed.

**Copy an edition to another deployment** (no model call; see [docs/copying-editions.md](docs/copying-editions.md)):

```sh
FROM_TOKEN=... TO_TOKEN=... node scripts/copy-edition.ts --from https://<source> --to https://<target> --dry-run   # counts only
FROM_TOKEN=... TO_TOKEN=... node scripts/copy-edition.ts --from https://<source> --to https://<target>             # the copy
```

**Keep this README's tables in step with a deployment:**

```sh
node scripts/sync-readme-census.ts https://<your-site>   # rewrites the census table from /api/engine/status
node scripts/sync-readme-fixes.ts                        # rewrites the fixes table from src/data/upstream-fixes.json
```

## What we found building it

- **Netlify's docs disagree with themselves.** The engine's read of docs.netlify.com (all 450 pages) raised the two red cards above. Both were checked by hand on the live pages and reported through the docs feedback form.
- **Thinking tokens are billed as output.** Our call ledger first read 414 credits against Netlify's AI inference bill of 422. Claude Haiku (265.1 against 265.1) and GPT nano (37.4 against 37.4) matched to the decimal; the gap was Gemini's thinking tokens, which the ledger now counts as output. The live check's credit figure is that ledger.
- **Migrations run only on Git builds.** Netlify applies `netlify/database/migrations` when it builds a deploy from Git, not on a manual upload, so every deploy here comes from Git.
- **A production build costs credits.** On a credit-based plan each production build uses credits, so `netlify.toml` skips production builds unless `ALLOW_PROD_BUILD=1` is set, and deploy previews carry the day-to-day work.
- **One cheap model alone finds more, and is less safe.** On the recorded answer key, Gemini 3.8 Flash alone marked 13 of 14 clashes red but also 4 pairs the key does not name, 2 of which look false. Two of three models from different providers kept false alarms at 0 of 10 ([table](#answer-key-and-jury-choice)).
- **A model's quote has to be checked.** Facts are kept only when their quote is on the page word for word and their number is in the quote; the model's wording is never used as the key of a hand check.

## Words we use

| Word | Meaning |
|---|---|
| Fact | A number with what it measures, its scope and unit, and the exact sentence it came from |
| Pair | Two facts about the same thing in the same scope whose values differ |
| Red card | A pair that at least two of three models call the same fact, in the same scope, in conflict |
| Grey card | A pair that is not a clash: a range, an option list, a different plan, or fewer than two votes |
| Checked by hand | A person opened both live pages and confirmed (or ruled out) the red card |
| Edition | A saved read of one docs site, with its own address `/app/site/{domain}` |
| Census | All saved editions together, on the census page |
| Live check | A capped check a visitor starts on the check page, with every gateway call shown as it is made |

## License

MIT. See [LICENSE](LICENSE). Copyright (c) 2026 jennycruzy.

## Limits

- Wording-only contradictions with no number are out of scope; the engine compares hard values.
- A clash that needs arithmetic (a Machine plus a volume adding up to a price) is out of scope.
- Red recall on the answer key is 11 of 14. The Cloudflare Worker size limit, the Railway Hobby replica count and the Temporal retention range are found by the pair stage but stay grey.
- A saved red card is the jury's answer until a person confirms it.
- Facts the model leaves out are not compared. A follow-up pass asks again about figures no fact covers, which closed the Netlify gap, but it is not a guarantee.
- The fetcher checks the address before each request; a host that changes its address between the check and the request is not caught.
- A live check reads at most 24 pages; on a very large docs site it reads the pages about pricing and limits first.
