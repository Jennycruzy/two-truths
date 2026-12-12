import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { addFlag } from "../../../lib/engagement";
import { allowRequest, callerBucket } from "../../../lib/ratelimit";
import { cardId } from "../../../lib/site-lookup";
import { readForm, reply } from "../../../lib/forms";

// "Not a clash?" on a card. One report counts per caller (a salted hash of the address); two from different callers hide the
// card until a person has looked again. Works from a plain form post and from a script.
export const POST: APIRoute = async ({ request, clientAddress }) => {
  const form = await readForm(request);
  const id = cardId(form.get("clash"));
  if (!id) return reply(request, form, 400, { ok: false, error: "a card is needed" });
  try {
    const db = openDb();
    if (!(await allowRequest(db, callerBucket("flag", clientAddress), 10, 3600))) {
      return reply(request, form, 429, { ok: false, error: "too many reports from this connection, try again later" }, { "retry-after": "3600" });
    }
    const r = await addFlag(db, id, callerBucket("flag", clientAddress), form.get("note"));
    if (!r) return reply(request, form, 404, { ok: false, error: "no such card" });
    return reply(request, form, 200, { ok: true, added: r.added, hidden: r.hidden }, {}, "flagged");
  } catch (err) {
    console.error("flag failed", err);
    return reply(request, form, 500, { ok: false, error: "the report could not be saved right now" });
  }
};
