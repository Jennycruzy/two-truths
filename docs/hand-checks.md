# Hand checks

A red card is the jury's answer until a person opens both live pages and confirms it. This page explains how that confirmation is stored, how it is matched to a card again after the engine reads a site a second time, and what happens when code cannot tell two facts apart.

Contents: [Who can set a check](#who-can-set-a-check) · [The key](#the-key) · [Finding the fact's own number](#finding-the-facts-own-number) · [When a rule changes](#when-a-rule-changes) · [Ambiguous facts and conflicts](#ambiguous-facts-and-conflicts) · [Related code and tests](#related-code-and-tests)

## Who can set a check

Only a person sets "checked by hand", through one token-guarded route (`POST /api/engine/hand-check`, the `x-probe-token` header must carry `PROBE_TOKEN`). Nothing else writes the flag: not the jury, not the engine run, not a copy from another deployment.

```sh
# confirm card 12 after opening both live pages
curl -s -X POST "$BASE/api/engine/hand-check" -H "x-probe-token: $PROBE_TOKEN" \
  -H "content-type: application/json" -d '{"clash": 12, "action": "confirm"}'

# rule it out, with a one-line reason; the card then shows as grey with the note
curl -s -X POST "$BASE/api/engine/hand-check" -H "x-probe-token: $PROBE_TOKEN" \
  -H "content-type: application/json" -d '{"clash": 12, "action": "not_clash", "note": "different plans"}'
```

On a saved edition a red card reads "awaiting hand check" until a person confirms it. A person can also rule a pair out; it then shows as grey with their note.

## The key

A check is kept by site and, for each of the pair's two sides, these four things:

1. the page (its address);
2. the verified quote, word for word;
3. the place in the quote where the fact's own number sits;
4. the number and its unit as code reads them.

No model wording is part of the key (no subject, attribute or scope that a model wrote), so a re-read in which the model words the attribute or scope differently still gets each check back. The only exception is two facts that nothing in the text tells apart: their attribute and scope are added to those two keys.

In the database the key is the SQL function `hand_check_side3` (migration `0020`), extended by `hand_check_side4` in `0022` for the marked ones. The code reaches it through `SIDE_SQL` in `src/lib/store.ts`.

What the key buys:

- A check **survives a re-read**: the same pair read again is the same pair.
- A check is **kept when its clash is gone**, until the pair is found again.
- A check **applies to every clash that shares the key**.
- A check made on one copy of an edition is not lost when the edition is copied (see [Copying editions](copying-editions.md)); the target keeps its own checks, and a check a source brought once is not brought again, even after the target moved it to a newer key.

## Finding the fact's own number

Code finds the number's place; it never uses the order in which a model listed its facts. When a quote holds the same number twice ("100 requests per minute and 100 MB of storage", "100 ms" and "100 s", "100 sites" and "100 s"), these rules apply in order, and the first one that settles it wins:

1. **The unit.** The fact owns the occurrence whose unit follows it as a whole word or a known alias (never the first letters of a longer word). A unit written per month, or as a rate, has to match in that form.
2. **The literal text.** A number written "125k" or "2M" is found as the fact wrote it.
3. **The table column.** For the same number and unit twice in a table row, the column whose scope and header share whole words decides the cell: scope "Free" under "Free plan", "Pro" under "Pro plan". "Pro" is not "Production".
4. **The clause, in a sentence.** Inside the number's own clause, the words that name what the number is about decide, in this order: subject and scope words that stand in one clause and not the other; then the attribute words (generic ones such as "limit" or "timeout" carry no weight); then a subject that opens the sentence.
5. **Not guessed.** When the subject and the attribute point at different clauses, the fact is marked instead of guessed.

How clauses are cut: a clause ends at a comma, semicolon, full stop, "and", "while", "whereas", "but" or a table cell, never inside a number such as 125,000 or 2.5. The words may stand before or after the number. A word that stands in every candidate clause, or in a label that opens the sentence, carries no weight.

A threshold word before a number ("above 100,000", "over 5 GB") marks where something else begins (a price per extra unit), so a number that follows one is not taken as the limit when another candidate remains.

The code is `src/core/position.ts`; the tests are `tests/own-number.test.ts` and `tests/fix-wording-cards.test.ts` (every card of a recorded census sample).

## When a rule changes

When a placement rule changes, facts placed by the earlier rules are placed again, and each hand check moves to its pair's new key:

- A check is **copied** when its old key fits several pairs.
- Keys that **swap or chain** are moved as a set.
- The plan for the move is written in one statement, together with the removal of the snapshot it came from, and is finished by the next run if a run stops part way.
- The only check ever removed is the **same ruling repeated under one key**. A different ruling that meets another stays under its old key and is listed with the conflicts.

## Ambiguous facts and conflicts

If the rules above still cannot tell two facts apart they are marked, and a check on one covers that one card only.

A pair that was checked two different ways is set aside and listed for a person. Two routes show what is waiting:

```sh
# how many checks there are, and how many are set aside
curl -s "$BASE/api/engine/hand-checks" -H "x-probe-token: $PROBE_TOKEN"

# the checks that could not be tied to one pair (checked twice, or with different verdicts)
curl -s "$BASE/api/engine/hand-checks?conflicts=1" -H "x-probe-token: $PROBE_TOKEN"
```

## Related code and tests

| What | Where |
|---|---|
| The confirm and rule-out route | `src/pages/api/engine/hand-check.ts` |
| The counts and conflicts route | `src/pages/api/engine/hand-checks.ts` |
| Keys, moves and the stored check | `src/lib/store.ts`, migrations `0017`, `0018`, `0020`, `0022`, `0023`, `0025` |
| Placing a fact's own number | `src/core/position.ts` |
| Tests | `tests/handcheck-keys.test.ts`, `tests/own-number.test.ts`, `tests/engine.test.ts`, `tests/routes.test.ts`, `tests/clash-view.test.ts` |
