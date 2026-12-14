# Copying editions

An edition (a site's pages, facts, pairs, votes, clashes, hand checks, cached model answers and scans) can be copied from one deployment's database to another's. Production is filled this way, so the figures in the README census match what visitors see. This page says how to run a copy and what it guarantees.

Contents: [Run a copy](#run-a-copy) · [What is copied and what is not](#what-is-copied-and-what-is-not) · [The guarantees](#the-guarantees) · [If a copy stops](#if-a-copy-stops) · [Related code and tests](#related-code-and-tests)

## Run a copy

Both deployments need the engine token (`PROBE_TOKEN`) set. When the two tokens are the same value, `PROBE_TOKEN` alone is enough.

```sh
# 1. dry run: prints the row counts on both sides and stops
FROM_TOKEN=... TO_TOKEN=... node scripts/copy-edition.ts \
  --from https://<source> --to https://<target> --dry-run

# 2. the copy
FROM_TOKEN=... TO_TOKEN=... node scripts/copy-edition.ts \
  --from https://<source> --to https://<target>

# 3. after a copy that stopped part way (from any machine)
FROM_TOKEN=... TO_TOKEN=... node scripts/copy-edition.ts \
  --from https://<source> --to https://<target> --resume
```

The script needs Node 24 (it runs TypeScript directly). The source and the target must be different addresses. A copy is a series of requests to `/api/engine/export` on the source and `/api/engine/import` on the target; it makes no model call and spends no credits.

## What is copied and what is not

Copied, table by table with parents first: `sites`, `hand_checks`, `hand_check_conflicts`, `pages`, `snippets`, `facts`, `pairs`, `votes`, `clashes`, `fixes`, `witness`, `scans`, `runs`, `model_cache`, `model_calls`, `featured`.

Not copied: game plays, reader flags and the daily budget stay where they are. The source's landing reads are not brought either.

## The guarantees

**Rows are matched by what they are, not by id.** A site by its domain, a page by its address, a fact by its text, and so on. A target that has its own rows takes a copy without a clash. Each pair is written with its lower fact id first (also enforced by a database constraint). A pair that swaps its two facts takes the side its fix rewords with it.

**Copying twice changes nothing the second time.** Rows the target already has are left as they are.

**A half copy is invisible.** Every row a copy brings in is tagged with its batch. Tagged rows stay out of the landing card, the census, the status route (including the paged pair list), the check page, the clash list, the jury cost and the model-call cost and credits until the last request publishes the batch, in one statement. During a copy a visitor sees exactly what was there before; after the last request they see all of it at once. One request is not a single database transaction; the batch is what makes a half copy invisible. A test reads the source of each of those queries and fails if any table a copy tags is read without the batch filter.

**The target keeps its own hand checks.** A check a source brought once is not brought again, even after the target moved it to a newer key. See [Hand checks](hand-checks.md).

**A page the target already has is never silently overwritten.** When the target has a page at the same address with another version, the newer of the two (by read time) is kept:

- A newer copy replaces the page's text and hash, with its snippets and facts, when the batch is published. The old version's facts, and the pairs, clashes, plays and flags built on them, go with it; the landing card is kept: each featured row is pointed at the copy's matching fact on the new version, and with no match it keeps its old fact.
- When the target's version is newer, the copy's facts for that page and anything that depends on them are left out and counted as skipped in the reply.

**Two copies into one site cannot interleave.** The second is refused. Every request of a copy renews its lock.

## If a copy stops

- A copy that sends nothing for **30 minutes** is given up and its rows are removed. This happens when the next copy touches the same source or site; no scheduled job does it.
- A first request that fails **before it wrote anything** leaves no batch and no lock, so the same command can be run again at once.
- A request that fails **after it wrote rows** leaves an open copy. `--resume` continues from the first table; the target remembers where the copy got to, so this works from any machine.
- When the publishing answer is lost, the script asks the target and reports the copy as published only if the batch is the one this run created.
- A token-guarded route lists and abandons batches:

```sh
# every copy with its state: open, stale (nothing for 30 minutes), published or abandoned
curl -s "$TARGET/api/engine/import-batches" -H "x-probe-token: $TO_TOKEN"

# throw away what an unfinished copy brought in and free its sites
curl -s -X POST "$TARGET/api/engine/import-batches" -H "x-probe-token: $TO_TOKEN" \
  -H "content-type: application/json" -d '{"abandon": 3}'
```

## Related code and tests

| What | Where |
|---|---|
| The script | `scripts/copy-edition.ts` |
| Export, import, batches and locks | `src/lib/transfer.ts`, `src/pages/api/engine/export.ts`, `src/pages/api/engine/import.ts`, `src/pages/api/engine/import-batches.ts` |
| Migrations | `0014`, `0017`, `0019`, `0020`, `0021`, `0023`, `0024` |
| Tests | `tests/copy-edition.test.ts`, `tests/hidden-rows.test.ts`, `tests/engine.test.ts`, `tests/handcheck-keys.test.ts`, `tests/routes.test.ts` |
