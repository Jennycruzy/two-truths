# Two Truths

**Built on Netlify:** three AI models from Anthropic, OpenAI and Google vote through Netlify AI Gateway; every page, fact, vote and hand check is stored in Netlify Database.

Two Truths reads a docs site and finds the places where two pages give different answers to the same question. Each one is shown as a red card with both quotes word for word and a link to both live pages.

**Live app:** https://twotruths-docs.netlify.app · [Play](https://twotruths-docs.netlify.app/app/play) · [Check](https://twotruths-docs.netlify.app/app/check) · [Census](https://twotruths-docs.netlify.app/app/census)

![A red card for Netlify Database backup retention: two pages say 3 days, one page says 7 days](docs/red-card-backup.png)

## What it has found

<!-- census:start -->
**26 docs sites checked: 1,149 pages read, 7,791 facts extracted.** 23 of them are saved census editions with 9 red cards between them: 9 checked by hand against the live pages. 631 more pairs had different numbers but were ruled not the same fact (grey).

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

**2. Real User Monitoring on the Personal plan: 24 hours or 7 days.** It was found on the engine's first full run of the Netlify docs; nobody had listed it before.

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

On the [check page](https://twotruths-docs.netlify.app/app/check) a visitor pastes a docs site address (or picks one of five suggestions) and a capped check runs now.

- It lists the site's pages from `llms.txt` and the sitemap, picks at most 24, the ones whose address mentions pricing, limits, quotas, plans and the like first, and reads them with the same fetcher rules as every other check (robots.txt, same site only, no private addresses).
- The page shows progress as it happens ("read 12/24 pages, 140 facts, 3 possible clashes") and every call to Netlify AI Gateway as it is made: the provider, the model, what it was asked, its answer and how long it took. Fact reading goes to Anthropic; each pair is voted on by three models from Anthropic, OpenAI and Google.
- The result is saved as an edition with its own address, `/app/site/{domain}`, listed with its red and grey cards and the pages that were not read.
- Limits, all in code (`src/lib/livecheck.ts`): one check per visitor every 10 minutes (counted by a salted hash of the address); at most two checks at once; no new check once the day's spend reaches 45 credits across all visitors, or all live checks together have spent 60 credits (`LIVE_TOTAL_CAP_CREDITS` sets the second cap), when the page says new checks are paused and every saved edition still opens; no model call is made at all unless `AI_CALLS_ENABLED=1` is set; a site checked live in the last 24 hours, and every census edition, opens as it is instead of being checked again; one check spends at most 15 credits.
- Credits are tokens times each model's published price times 180 per dollar, from the call ledger. Checked against Netlify's AI inference bill on 14 Dec: the ledger said 414 credits and the bill said 422 (Claude Haiku 265.1 against 265.1, GPT nano 37.4 against 37.4); the gap was Gemini's thinking tokens, which are now counted as output.
- Real cost, measured on the preview, at 30 pages (now 24) each, before pages were read side by side: a small docs site (hono.dev) cost 0.88 credits ($0.005) in 16 gateway calls; a pricing-heavy one (neon.com) cost 8.3 credits ($0.046) in 80 calls, with 10 red and 4 grey cards.

## Share images and the first screen

- Every page has Open Graph and Twitter image meta. The landing (`/og/home.png`, with the Netlify hook), the game (`/og/play.png`) and a finished game (`/og/result/6of8.png`, the score and the hook) have pictures drawn from plain text and the stored landing card; each card page has its own, drawn from the stored card with its two numbers (`/og/card/{site}/{id}.png`). The CDN keeps them. They are drawn from plain text with satori and sharp: no model is called.
- The landing's first screen has the clash, the three-step path (play 8 rounds, open a real clash, check a docs site live) and one row of proof read from the fix tracker (merged, accepted elsewhere, reported). The census opens with the same row, larger.
- Model calls are off unless `AI_CALLS_ENABLED=1` is set in the site environment; the stronger jury is never asked.

## Cards, site desks and feeds

Every card has its own address, and every site has a desk. Links below are on the pull request preview; the same paths work on any deploy.

| What | Address |
|---|---|
| A clash card: both quotes word for word with links, the three votes, hand-check status, fix wording | [https://deploy-preview-5--twotruths-docs.netlify.app/app/site/docs.netlify.com/clash/183](https://deploy-preview-5--twotruths-docs.netlify.app/app/site/docs.netlify.com/clash/183) |
| The same card as Markdown | [https://deploy-preview-5--twotruths-docs.netlify.app/app/site/docs.netlify.com/clash/183.md](https://deploy-preview-5--twotruths-docs.netlify.app/app/site/docs.netlify.com/clash/183.md) |
| A site desk: last scan, every card (red first, grey folded), pages read and not read with reasons, scan history | [https://deploy-preview-5--twotruths-docs.netlify.app/app/site/docs.netlify.com](https://deploy-preview-5--twotruths-docs.netlify.app/app/site/docs.netlify.com) |
| RSS feed of a site's red cards | [https://deploy-preview-5--twotruths-docs.netlify.app/app/site/docs.netlify.com/feed.xml](https://deploy-preview-5--twotruths-docs.netlify.app/app/site/docs.netlify.com/feed.xml) |
| Clashes as JSON (hand-checked or 3-of-3 reds; `all=1` for every card; at most 100 a page; 60 requests a minute per caller) | [https://deploy-preview-5--twotruths-docs.netlify.app/api/clashes?site=docs.netlify.com](https://deploy-preview-5--twotruths-docs.netlify.app/api/clashes?site=docs.netlify.com) |
| `llms.txt` for this site | [https://deploy-preview-5--twotruths-docs.netlify.app/llms.txt](https://deploy-preview-5--twotruths-docs.netlify.app/llms.txt) |
| Fixes reported upstream, with live state | [https://deploy-preview-5--twotruths-docs.netlify.app/app/check#fix-tracker](https://deploy-preview-5--twotruths-docs.netlify.app/app/check#fix-tracker) |

On a card, **Not a clash?** records one report per reader (counted by a salted one-way hash of the address, never the address); two reports from different readers hide the card until a person has looked again. **Track a fix** takes a link to a GitHub pull request or issue (github.com only); it is stored and shown only after a person approves it. A scheduled function reads the state, review decision and merge date of every tracked pull request or issue from GitHub's public API each hour, with no token, using the ETag of the last answer so an unchanged answer costs nothing against GitHub's limit. The list of upstream fixes above lives in `src/data/upstream-fixes.json`; the README table and the site both read it (`node scripts/sync-readme-fixes.ts` rewrites the table).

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
- **Hand check.** On a saved edition a red card reads "awaiting hand check" until a person confirms it through a token-guarded route. A person can also rule a pair out; it then shows as grey with their note. A check is kept by site and, for each side, the page, the verified quote, the place in the quote where the fact's own number sits, and the number and its unit as code reads them. Code finds that place, from the quote and the fact's own unit, never from the order a model listed its facts in: when a quote holds the same number twice ("100 requests per minute and 100 MB of storage", "100 ms" and "100 s", "100 sites" and "100 s"), the fact owns the one whose unit follows it as a whole word or known alias (never the first letters of a longer word), and a unit written per month or as a rate has to match in that form. For the same number and unit twice, the column whose scope and header share whole words decides the cell of a table row (scope "Free" under "Free plan", "Pro" under "Pro plan"; "Pro" is not "Production"), and in a sentence the words that name what the number is about (subject and scope) that stand in one clause and not the other decide first, then the attribute words (generic ones such as "limit" or "timeout" carry no weight), then a subject that opens the sentence, inside the number's own clause; when the subject and the attribute point at different clauses the fact is marked instead of guessed (clauses end at a comma, semicolon, full stop, "and", "while", "whereas", "but" or a table cell, never inside a number such as 125,000 or 2.5; the words may stand before or after the number; a word that stands in every candidate clause, or in a label that opens the sentence, carries no weight). A number written "125k" or "2M" is found as the fact wrote it. When a rule changes, facts placed by the earlier rules are placed again and each hand check moves to its pair's new key (a check is copied when its old key fits several pairs; keys that swap or chain are moved as a set, from a plan that is written in one statement with the removal of the snapshot it came from and finished by the next run if a run stops part way; the only check ever removed is the same ruling repeated under one key, and a different ruling that meets another stays under its old key and is listed with the conflicts). If those still cannot tell two facts apart they are marked, and a check on one covers that one card only. No model wording is in the key, except for two facts that nothing in the text tells apart: their attribute and scope are added to those two keys. A re-read that words the attribute or scope differently still gets each check back, a check whose clash is gone is kept until the pair is found again, and a pair that was checked two different ways is set aside and listed for a person on a token-guarded route.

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
| `flags`, `fixes` | "Not a clash?" reports (one per caller hash, closed when a person re-checks) and tracked fixes: reader links waiting for approval, and the upstream list with state, review decision and merge date from GitHub |
| `rate_limits` | Request counts per caller: a one-way hash salted with `RATE_SALT` and the date, deleted within two hours (with no salt set, one shared count and no hash) |
| `status_cache` | The public status, worked out about once a minute (two requests that arrive together after it expires may each work it out) |
| `import_map` | Which row here stands for which row in the database an edition was copied from, and whether the pair's two facts swapped places on the way |
| `import_batches`, `import_locks`, `import_page_swaps` | One row per copy: when it last sent a request, where it got to, whether it was published or abandoned; which sites a running copy holds; and the copy's version of a page the target already had, applied when the copy is published |

Migrations are in `netlify/database/migrations`. In our own testing, each pull request ran against its own Netlify Database branch, so changes to the schema and the data were tried before reaching production.

## Guarantees

| Guarantee | Where | Test |
|---|---|---|
| A fact is kept only if its quote is on the page word for word | `src/core/facts.ts` (`verifyFact`), `src/core/text.ts` (`findQuote`) | `tests/facts.test.ts`, `tests/text.test.ts` |
| No number on the landing card is typed by hand: it is read from the live page and stored | `src/lib/landing.ts` | `tests/landing.test.ts` |
| A red card needs two of three models, and a single model cannot make one | `src/core/jury.ts` (`decide`) | `tests/jury.test.ts`, `tests/answer-key.test.ts` |
| A range or option list is never turned into a clash by code: the span is read at the fact's own number, option words count only just before it, dates are not ranges, and an exception counts only on the whole number in its unit | `src/core/within.ts`, `src/core/units.ts`, `src/core/pair.ts` | `tests/within.test.ts` (four realistic look-alike cases and two random attacks), `tests/pair.test.ts` |
| Only a person sets "checked by hand"; a check is keyed by page, quote, number position and number (no model wording; the key is the SQL function `hand_check_side3` from migration `0020`, extended by `hand_check_side4` in `0022` for the marked ones, and the code uses it through `SIDE_SQL` in `src/lib/store.ts`), survives a re-read with reworded attributes, is kept when its clash is gone, applies to every clash that shares the key, and ambiguous ones are listed on `GET /api/engine/hand-checks?conflicts=1` | `src/pages/api/engine/hand-check.ts`, `src/pages/api/engine/hand-checks.ts`, `src/lib/store.ts`, migrations `0017`, `0018`, `0020`, `0022`, `0023` and `0025` | `tests/handcheck-keys.test.ts`, `tests/own-number.test.ts`, `tests/engine.test.ts`, `tests/routes.test.ts`, `tests/clash-view.test.ts` |
| Admin routes answer only the engine token, checked in constant time | `src/lib/token.ts` and the routes under `src/pages/api/engine` and `netlify/functions` | `tests/token.test.ts`, `tests/routes.test.ts` |
| The public status route is paged to 100, limited per caller, and its counting queries are worked out about once a minute (two requests that arrive together after the minute may both work it out) | `src/pages/api/engine/status.ts`, `src/lib/ratelimit.ts`, `src/lib/status.ts` | `tests/routes.test.ts`, `tests/status.test.ts` |
| The fetcher reads public addresses on the same site only (a.netlify.app and evil.netlify.app are two sites; IPv6 forms that wrap a private IPv4, including IPv4-compatible, mapped, SIIT, NAT64 and 6to4, and trailing-dot host names are refused), and follows redirects by hand | `src/lib/fetcher.ts` | `tests/fetcher.test.ts` |
| Page views read the database only; the refresh runs every 6 hours, renews a good read after 20 hours, and after failed reads waits 1, 2, 4, 8 then 12 hours, meeting each wait at the next 6-hour tick (the stored card is kept whatever a read does, so it is never blank); the rate-limit clean-up and the refresh run apart | `src/lib/landing.ts`, `netlify/functions/landing-refresh.mts` | `tests/landing.test.ts` (simulated hourly ticks), `tests/landing-function.test.ts` |
| Copying an edition matches rows by what they are, not by id, and writes each pair with its lower fact id first (also enforced by a constraint); a pair that swaps its two facts takes the side its fix rewords with it. Every row a copy brings in is tagged with its batch and stays out of the landing card, the census, the status route (including the paged pair list), the check page, the clash list, the jury cost and the model-call cost and credits until the last request publishes the batch, in one statement; one test reads the source of each of those queries and fails if any table a copy tags is read without the batch filter. When the target already has a page at the same address with another version, the newer of the two (by read time) is kept: a newer copy replaces the page's text and hash, with its snippets and facts, when the batch is published (the old version's facts, and the pairs, clashes, plays and flags built on them, go with it; the landing card is kept: each featured row is pointed at the copy's matching fact on the new version, and with no match it keeps its old fact), and when the target's is newer the copy's facts for that page and anything that depends on them are left out and counted as skipped in the reply. Rows the target already shows are never hidden or changed: during a copy a visitor sees exactly what was there before, and after the last request sees all of it at once. Two copies into one site cannot interleave (the second is refused), every request of a copy renews its lock, a copy that sends nothing for 30 minutes is given up and its rows removed (this happens when the next copy touches the same source or site; no scheduled job does it), a first request that fails before it wrote anything leaves no batch and no lock, so the same command can be run again at once, while one that fails after it wrote rows leaves an open copy that `--resume` continues from the first table, and a token-guarded route lists and abandons batches. The target keeps its own hand checks, a check a source brought once is not brought again (even after the target moved it to a newer key), and when the publishing answer is lost the script asks the target and reports the copy as published only if the batch is the one this run created; the source's landing reads are not brought, a copy can resume from any machine (the target keeps where the copy got to), and the same copy changes nothing the second time. One request is not a single database transaction; the batch is what makes a half copy invisible | `src/lib/transfer.ts`, `scripts/copy-edition.ts`, `src/pages/api/engine/import-batches.ts`, migrations `0014`, `0017`, `0019`, `0020`, `0021`, `0023` and `0024` | `tests/copy-edition.test.ts`, `tests/hidden-rows.test.ts`, `tests/engine.test.ts`, `tests/handcheck-keys.test.ts`, `tests/routes.test.ts` |
| A model with no price is refused before any call is paid for, so cost can never read as zero; an old call with no price shows as unpriced | `src/lib/extract.ts`, `src/lib/engine.ts`, `src/lib/status.ts` | `tests/extract.test.ts`, `tests/hardening.test.ts`, `tests/status.test.ts` |
| Pairing, recording and the jury stop at the run's deadline. Pairing visits each pair once under its smallest shared word bucket, with no list of visited pairs. It counts every candidate against a work limit (400 million) and stops with the pairs found so far at 50,000 new pairs; a site with exactly 50,000 finishes as a normal run. Pairs already stored do not count towards the limit. A run that stops keeps its place, the bucket and how many of its candidates were done, and the next run goes on from there to the last bucket, so repeated runs add more pairs each time until all are found, even when one bucket alone is bigger than a run's budget. Facts added to buckets before the place while a pass is unfinished are paired by the next pass, which starts at the first bucket. Measured on the shared two-CPU box with 40 products and three-word attributes from 25 common docs words: 5,000 facts pair in about 3 s; 20,000 facts take about 55 s and find 412,000 pairs; an all-"duration" bucket of 6,000 takes about 27 s | `src/core/pair.ts`, `src/lib/engine.ts`, `netlify/functions/engine-run-background.mts` | `tests/pair.test.ts` ("attack: pairing on realistic docs facts", "limits"), `tests/hardening.test.ts` |
| Red cards that share one fact row (the same fact on one side) and agree on the other side's value as code reads it are one card, whatever the model called the subject or attribute, in any order; two facts that only share a quote ("logs and metrics are both kept 7 days", the Free and Pro cells of one row) stay two cards | `src/lib/clash-view.ts` | `tests/clash-view.test.ts` |
| The votes on file for a pair are exactly the votes behind its verdict | `src/lib/store.ts` (`saveVotes`) | `tests/store.test.ts`, `tests/engine.test.ts` |

## Privacy

No account and no personal data. The app stores the docs pages it reads and the facts pulled from them. To limit requests to the data routes we count them per caller: a one-way hash of the address (salted with a secret and different each day) and the number of requests in the current minute. These counts are deleted within two hours. A card report is counted under the same kind of hash without the date, so one reader counts once and cannot report again after midnight, and a live check keeps its hash for the ten-minute wait; for an IPv6 address only the first 64 bits are used. The address itself is never stored. Company names appear as text only; quotes are short, word for word, and link to the live page.

## Run it locally

```sh
npm install
npm run dev
npm test
```

Tests use Vitest and an in-memory Postgres, so they need no network and no keys. The site is Astro 7 with the Netlify adapter and Netlify Functions, with Zod for schemas and Motion for the animations.

To record the answers again for a changed filter or prompt: `DEPLOY_URL=https://<preview> PROBE_TOKEN=... node scripts/record-fixtures.ts`, then `node scripts/record-jury.ts`. To compare jury setups offline: `node scripts/compare-jury.ts`. To copy a finished edition from one deployment to another: `node scripts/copy-edition.ts --from <url> --to <url>` (see the header of that script).

## Limits

- Wording-only contradictions with no number are out of scope; the engine compares hard values.
- A clash that needs arithmetic (a Machine plus a volume adding up to a price) is out of scope.
- Red recall on the answer key is 11 of 14. The Cloudflare Worker size limit, the Railway Hobby replica count and the Temporal retention range are found by the pair stage but stay grey.
- A saved red card is the jury's answer until a person confirms it.
- Facts the model leaves out are not compared. A follow-up pass asks again about figures no fact covers, which closed the Netlify gap, but it is not a guarantee.
- The fetcher checks the address before each request; a host that changes its address between the check and the request is not caught.
