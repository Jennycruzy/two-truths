// What a route that changes data asks of a request before it does anything: it must come from a page of this site (a browser sends
// the Origin header on a post), and a route that takes JSON must be sent as JSON. A cross-site form post or a plain script that
// posts text/plain is turned away.

const json = (status: number, error: string) =>
  new Response(JSON.stringify({ ok: false, error }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** The origins this deploy answers on: the request's own, and the ones Netlify names for the deploy. The Host header is not used. */
function ownOrigins(siteUrl: URL, env: Record<string, string | undefined>): Set<string> {
  const out = new Set<string>([siteUrl.origin]);
  for (const v of [env.URL, env.DEPLOY_PRIME_URL, env.DEPLOY_URL]) {
    try {
      if (v) out.add(new URL(v).origin);
    } catch {
      /* not an address */
    }
  }
  return out;
}

/** True when the Origin header is exactly one of this site's own origins: same scheme, host and port. */
export function sameSiteOrigin(request: Request, siteUrl: URL, env: Record<string, string | undefined> = process.env): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return ownOrigins(siteUrl, env).has(new URL(origin).origin);
  } catch {
    return false;
  }
}

export const isJson = (request: Request): boolean => /^application\/json\s*(;|$)/i.test(request.headers.get("content-type") ?? "");

/** A response that turns the request away, or null when it may go on. `needJson` is false for a route that also takes a form post. */
export function guardPost(request: Request, siteUrl: URL, needJson = true, env: Record<string, string | undefined> = process.env): Response | null {
  if (!sameSiteOrigin(request, siteUrl, env)) return json(403, "this request must come from a page of this site");
  if (needJson && !isJson(request)) return json(415, "send the request as application/json");
  return null;
}
