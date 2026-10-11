/**
 * Map a PR file's patch (from pulls.listFiles) to the new-side lines GitHub
 * accepts review comments on. A multi-line suggestion must sit inside one
 * hunk, so we keep hunks separate.
 */
export interface HunkRange {
  /** New-side line range covered by the hunk, inclusive. */
  start: number;
  end: number;
  /** New-side lines that were added (not context). */
  added: number[];
}

export function parsePatchHunks(patch: string | undefined): HunkRange[] {
  if (!patch) return [];
  const hunks: HunkRange[] = [];
  let cur: HunkRange | null = null;
  let line = 0;
  for (const l of patch.split('\n')) {
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (m) {
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      cur = { start, end: start + Math.max(count, 1) - 1, added: [] };
      if (count > 0) hunks.push(cur);
      line = start;
      continue;
    }
    if (!cur) continue;
    if (l.startsWith('+')) {
      cur.added.push(line);
      line++;
    } else if (l.startsWith(' ') || l === '') {
      line++;
    }
    // '-' lines and "\ No newline" do not advance the new side.
  }
  return hunks;
}

/** True when start..end lies inside a single hunk, so it can be a suggestion. */
export function canSuggest(hunks: readonly HunkRange[], start: number, end: number): boolean {
  return hunks.some((h) => start >= h.start && end <= h.end);
}
