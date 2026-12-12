import type { APIRoute } from "astro";
import { openDb } from "../../../lib/db";
import { submitFix } from "../../../lib/engagement";
import { allowRequest, callerBucket } from "../../../lib/ratelimit";
import { cardId } from "../../../lib/site-lookup";
import { readForm, reply } from "../../../lib/forms";

// "Track a fix": a pasted GitHub pull request or issue link. It is stored waiting for approval and is not shown until approved.
export const POST: APIRoute = async ({ request, clientAddress }) => {
  const form = await readForm(request);
  const id = cardId(form.get("clash"));
  if (!id) return reply(request, form, 400, { ok: false, error: "a card is needed" });
  try {
    const db = openDb();
    if (!(await allowRequest(db, callerBucket("fix", clientAddress), 10, 3600))) {
      return reply(request, form, 429, { ok: false, error: "too many links from this connection, try again later" }, { "retry-after": "3600" });
    }
    const r = await submitFix(db, id, form.get("link") ?? "");
    if (!r.ok) return reply(request, form, r.error === "no such card" ? 404 : 400, { ok: false, error: r.error });
    return reply(request, form, 200, { ok: true, kind: r.kind, pending: true }, {}, "fix");
  } catch (err) {
    console.error("fix link failed", err);
    return reply(request, form, 500, { ok: false, error: "the link could not be saved right now" });
  }
};
