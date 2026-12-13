// A reading kept in status_cache for a while. When it is old, one request works it out again and every other request that
// arrives meanwhile waits for that one reading (or takes the old copy) instead of running the same queries. A reading that takes
// too long is abandoned, and the old copy is served if there is one.
import type { Db } from "./db.ts";

const inflight = new Map<string, Promise<unknown>>();

export const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((ok, no) => {
    const t = setTimeout(() => no(new Error("timed out")), ms);
    p.then((v) => { clearTimeout(t); ok(v); }, (e) => { clearTimeout(t); no(e); });
  });

export async function cachedJson<T>(db: Db, name: string, ttlMs: number, compute: () => Promise<T>, o: { now?: () => number; timeoutMs?: number } = {}): Promise<T> {
  const now = o.now ?? Date.now;
  const [hit] = await db.sql<{ body: T; computed_at: Date | string }>`SELECT body, computed_at FROM status_cache WHERE name = ${name}`;
  const at = hit ? new Date(hit.computed_at).getTime() : 0;
  if (hit && now() - at < ttlMs && now() >= at) return hit.body;
  let work = inflight.get(name) as Promise<T> | undefined;
  if (!work) {
    work = (async () => {
      const v = await withTimeout(compute(), o.timeoutMs ?? 5000);
      await db.sql`
        INSERT INTO status_cache (name, body, computed_at) VALUES (${name}, ${JSON.stringify(v)}::jsonb, ${new Date(now()).toISOString()})
        ON CONFLICT (name) DO UPDATE SET body = EXCLUDED.body, computed_at = EXCLUDED.computed_at`;
      return v;
    })();
    inflight.set(name, work);
    const clear = () => { if (inflight.get(name) === work) inflight.delete(name); };
    work.then(clear, clear);
  }
  try {
    return await work;
  } catch (e) {
    if (hit) return hit.body;
    throw e;
  }
}
