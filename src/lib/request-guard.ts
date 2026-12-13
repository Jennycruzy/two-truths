// What a route that changes data asks of a request before it does anything: it must come from a page of this site (a browser sends
// the Origin header on a post), and a route that takes JSON must be sent as JSON. A cross-site form post or a plain script that
// posts text/plain is turned away.

const json = (status: number, error: string) =>
  new Response(JSON.stringify({ ok: false, error }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** True when the Origin header names this site. */
export function sameSiteOrigin(request: Request, siteUrl: URL): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    const o = new URL(origin);
    return o.origin === siteUrl.origin || o.host === (request.headers.get("host") ?? siteUrl.host);
  } catch {
    return false;
  }
}

export const isJson = (request: Request): boolean => /^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "");

/** A response that turns the request away, or null when it may go on. `needJson` is false for a route that also takes a form post. */
export function guardPost(request: Request, siteUrl: URL, needJson = true): Response | null {
  if (!sameSiteOrigin(request, siteUrl)) return json(403, "this request must come from a page of this site");
  if (needJson && !isJson(request)) return json(415, "send the request as application/json");
  return null;
}
