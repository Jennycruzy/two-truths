import { timingSafeEqual } from "node:crypto";

/** True when the request carries the engine token. Compares in constant time. */
export function tokenOk(given: string | null, expected: string | undefined): boolean {
  if (!expected || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
