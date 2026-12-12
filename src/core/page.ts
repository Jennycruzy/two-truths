// The shape every parsed page ends up in, whether it came from Markdown or HTML.

export type UnitKind = "heading" | "text" | "item" | "row";

export interface PageUnit {
  kind: UnitKind;
  /** Plain text as a reader sees it. Table rows are the cells joined with " | ". */
  text: string;
  /** Headings above this unit, outermost first. */
  headingPath: string[];
  /** For a table row: the header cells joined with " | ". */
  tableHeader?: string;
  /**
   * A line from a code block or transcript that states a limit. It can be sent to a model like any
   * snippet, but it is not part of the page text, so adding one never changes the page hash.
   */
  code?: boolean;
}

export interface ParsedPage {
  title: string | null;
  units: PageUnit[];
}

export interface LaidOutUnit extends PageUnit {
  /** Where the unit starts in the page text. */
  offset: number;
}

export interface PageText {
  title: string | null;
  /** The page as plain text: one line per unit. This is what the hash and the quote check use. */
  text: string;
  units: LaidOutUnit[];
}

/** Offsets from here up mark code lines, which are read but are not part of the page text. */
export const CODE_OFFSET_BASE = 1_000_000_000;

/** Joins the units into the page text and records where each one starts. */
export function layoutPage(page: ParsedPage): PageText {
  let offset = 0;
  const units: LaidOutUnit[] = [];
  const lines: string[] = [];
  let codeLines = 0;
  for (const u of page.units) {
    if (u.code) {
      // A code line is not in the page text, so its offset says so: it sits far beyond the end of the page.
      units.push({ ...u, offset: CODE_OFFSET_BASE + codeLines++ });
      continue;
    }
    units.push({ ...u, offset });
    lines.push(u.text);
    offset += u.text.length + 1;
  }
  return { title: page.title, text: lines.join("\n"), units };
}

/** Tracks the heading stack while a page is walked from top to bottom. */
export class HeadingTracker {
  private stack: string[] = [];
  private readonly title: string | null;

  constructor(title: string | null = null) {
    this.title = title;
  }

  push(level: number, text: string): void {
    const depth = Math.max(1, Math.min(level, 6));
    this.stack.length = Math.min(this.stack.length, depth - 1);
    while (this.stack.length < depth - 1) this.stack.push("");
    this.stack[depth - 1] = text;
  }

  path(): string[] {
    const parts = this.stack.filter((s) => s.length > 0);
    if (this.title && parts[0] !== this.title) parts.unshift(this.title);
    return parts;
  }
}
