// Reading a small form body and answering it: JSON for a script, a redirect back to the card for a plain form post.

export interface Fields {
  get(name: string): string | null;
  /** Where to go back to after a form post; only a path on this site is accepted. */
  back: string | null;
}

export async function readForm(request: Request): Promise<Fields> {
  const type = request.headers.get("content-type") ?? "";
  let map = new Map<string, string>();
  try {
    if (type.includes("application/json")) {
      const body = (await request.json()) as Record<string, unknown>;
      for (const [k, v] of Object.entries(body ?? {})) if (typeof v === "string" || typeof v === "number") map.set(k, String(v));
    } else {
      const data = await request.formData();
      for (const [k, v] of data.entries()) if (typeof v === "string") map.set(k, v);
    }
  } catch {
    map = new Map();
  }
  const back = map.get("back") ?? null;
  return { get: (n) => map.get(n) ?? null, back: back && /^\/app\/site\/[a-z0-9.-]+\/clash\/[0-9]+$/.test(back) ? back : null };
}

export function reply(request: Request, form: Fields, status: number, body: Record<string, unknown>, extra: Record<string, string> = {}, done?: string): Response {
  const wantsPage = !(request.headers.get("content-type") ?? "").includes("application/json") && (request.headers.get("accept") ?? "").includes("text/html");
  if (wantsPage && form.back) {
    const note = body.ok ? `done=${done ?? "ok"}` : `error=${encodeURIComponent(String(body.error ?? "failed"))}`;
    return new Response(null, { status: 303, headers: { location: `${form.back}?${note}#actions`, "cache-control": "no-store", ...extra } });
  }
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });
}
