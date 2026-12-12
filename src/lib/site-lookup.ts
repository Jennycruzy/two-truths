// Finds a published site by its domain. Domains are matched in lower case, as plain host names.
import type { Db } from "./db.ts";

export interface SiteRow {
  id: number;
  domain: string;
  source: string;
  lastScanAt: string | null;
}

const HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;

export async function findSite(db: Db, domain: string | undefined | null): Promise<SiteRow | null> {
  const d = (domain ?? "").trim().toLowerCase();
  if (!HOST.test(d)) return null;
  const [r] = await db.sql<{ id: number; domain: string; source: string; last_scan_at: Date | string | null }>`
    SELECT id, domain, source, last_scan_at FROM sites WHERE domain = ${d} AND published_at IS NOT NULL`;
  return r ? { id: r.id, domain: r.domain, source: r.source, lastScanAt: r.last_scan_at ? new Date(r.last_scan_at).toISOString() : null } : null;
}

/** A card id from a path: digits only. */
export const cardId = (raw: string | undefined | null): number | null => (/^[1-9][0-9]{0,9}$/.test(raw ?? "") ? Number(raw) : null);
