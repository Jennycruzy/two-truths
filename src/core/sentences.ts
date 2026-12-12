// Sentence splitter for documentation prose. Keeps "e.g.", "vs.", decimals, versions and
// product names like Node.js in one piece.

export interface Sentence {
  text: string;
  /** Start of the sentence inside the text that was split. */
  offset: number;
}

const ABBREVIATIONS = new Set([
  "e.g", "eg", "i.e", "ie", "vs", "approx", "inc", "ltd", "co", "no", "nos", "fig", "ca", "cf", "mr", "mrs", "ms",
  "dr", "st", "v", "al", "etc", "est", "max", "min", "avg", "sec", "min", "approx", "incl", "excl",
]);

const NEXT_STARTS = /^["'(\[`$“‘*A-Z0-9]/;

export function splitSentences(text: string): Sentence[] {
  const out: Sentence[] = [];
  const boundary = /[.!?]["')\]”’]*\s+/g;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = boundary.exec(text)) !== null) {
    const after = text.slice(m.index + m[0].length);
    if (!NEXT_STARTS.test(after)) continue;
    const before = text.slice(start, m.index);
    const lastWord = (before.match(/([A-Za-z.]+)$/)?.[1] ?? "").toLowerCase();
    if (text[m.index] === ".") {
      if (/^[A-Za-z]$/.test(lastWord)) continue;
      if (ABBREVIATIONS.has(lastWord.replace(/\.$/, "")) && lastWord !== "etc") continue;
      if (lastWord === "etc" && /^[a-z]/.test(after)) continue;
      if (/\b[a-z]\.[a-z]$/i.test(before)) continue;
    }
    pushSentence(out, text, start, m.index + m[0].replace(/\s+$/, "").length);
    start = m.index + m[0].length;
  }
  pushSentence(out, text, start, text.length);
  return out;
}

function pushSentence(out: Sentence[], text: string, start: number, end: number): void {
  const raw = text.slice(start, end);
  const lead = raw.length - raw.trimStart().length;
  const trimmed = raw.trim();
  if (trimmed) out.push({ text: trimmed, offset: start + lead });
}
