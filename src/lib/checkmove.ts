// Plans how hand checks follow their pairs to new keys. Pure, so every case can be tested and attacked on its own.
//
// A check sits under a key. When facts are placed again, the pair it belonged to has a new key (and a key can fit several
// pairs). Every check is given the key of its pair; keys may swap or chain, which is only a problem when two checks end
// up under one key. Then the ruling is never thrown away: the same ruling twice is kept once, and a different ruling stays
// where it was and is listed as a conflict for a person.

export interface Check {
  id: number;
  site: number;
  key: string;
  kind: string;
}

export interface MovePlan {
  /** Checks that end under another key than they have now. */
  moves: { id: number; key: string }[];
  /** Checks whose ruling already stands, as the same ruling, under their destination. They are the only rows ever removed. */
  duplicates: number[];
  /** A check copied to every further pair its old key fitted. */
  copies: { from: number; key: string }[];
  /** Rulings that met a different ruling under the key they wanted; both stay (the loser keeps its old key) and the meeting is listed. */
  conflicts: { id: number; key: string }[];
}

/** `targets` maps a check to the new keys of the pairs its key fitted (several when the old key fitted several pairs). */
export function planMoves(checks: Check[], targets: Map<number, string[]>): MovePlan {
  const byId = new Map(checks.map((c) => [c.id, c]));
  const pos = new Map<number, string>();
  const extra = new Map<number, string[]>();
  for (const c of checks) {
    const t = [...new Set(targets.get(c.id) ?? [])].sort();
    if (t.length === 0 || t.includes(c.key)) {
      pos.set(c.id, c.key);
      extra.set(c.id, t.filter((k) => k !== c.key));
    } else {
      pos.set(c.id, t[0]);
      extra.set(c.id, t.slice(1));
    }
  }
  const duplicates = new Set<number>();
  const conflicts: MovePlan["conflicts"] = [];
  for (let again = true; again; ) {
    again = false;
    const claims = new Map<string, number[]>();
    for (const c of checks) {
      if (duplicates.has(c.id)) continue;
      const k = `${c.site}\u0000${pos.get(c.id)}`;
      claims.set(k, [...(claims.get(k) ?? []), c.id]);
    }
    for (const ids of claims.values()) {
      if (ids.length < 2) continue;
      // a check that stays wins over one that arrives; then the older row
      const ranked = [...ids].sort((a, b) => Number(pos.get(b) === byId.get(b)!.key) - Number(pos.get(a) === byId.get(a)!.key) || a - b);
      const winner = byId.get(ranked[0])!;
      for (const id of ranked.slice(1)) {
        const loser = byId.get(id)!;
        if (loser.kind === winner.kind) duplicates.add(id);
        else {
          conflicts.push({ id, key: pos.get(id)! });
          pos.set(id, loser.key);
        }
        again = true;
      }
    }
  }
  const held = new Map<string, Check>();
  for (const c of checks) if (!duplicates.has(c.id)) held.set(`${c.site}\u0000${pos.get(c.id)}`, c);
  const copies: MovePlan["copies"] = [];
  for (const c of checks) {
    if (duplicates.has(c.id)) continue;
    for (const key of extra.get(c.id) ?? []) {
      const at = held.get(`${c.site}\u0000${key}`);
      if (!at) {
        copies.push({ from: c.id, key });
        held.set(`${c.site}\u0000${key}`, c);
      } else if (at.kind !== c.kind) conflicts.push({ id: c.id, key });
    }
  }
  const moves = checks.filter((c) => !duplicates.has(c.id) && pos.get(c.id) !== c.key).map((c) => ({ id: c.id, key: pos.get(c.id)! }));
  return { moves, duplicates: [...duplicates], copies, conflicts };
}
