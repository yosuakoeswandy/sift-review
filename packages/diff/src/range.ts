// Resolving a (side, startLine, endLine) range to diff lines.
//
// The validator and the UI both call these functions, so they cannot disagree
// about which lines an anchor, a focus range or a walkthrough slice covers.

import type { DiffFile, DiffHunk, DiffLine, DiffSide } from "./model.ts";

/** How many missing line numbers a failed resolve reports at most. */
export const MAX_MISSING_REPORTED = 7;

export type ResolveRangeResult =
  | { ok: true; lines: DiffLine[] }
  | {
      ok: false;
      /** "invalid-range": not whole numbers with 1 <= startLine <= endLine. */
      reason: "invalid-range" | "not-visible";
      /** The first line of the range that no hunk shows; null for an invalid range. */
      line: number | null;
      /** The first lines of the range that no hunk shows, at most MAX_MISSING_REPORTED. */
      missing: number[];
      message: string;
    };

const visibleCache = new WeakMap<DiffFile, Record<DiffSide, Set<number>>>();

/** The line numbers a file's hunks show on one side: context plus added (RIGHT) or removed (LEFT). */
export function visibleLineNumbers(file: DiffFile, side: DiffSide): ReadonlySet<number> {
  let cached = visibleCache.get(file);
  if (!cached) {
    cached = { LEFT: new Set(), RIGHT: new Set() };
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.oldLine !== null) cached.LEFT.add(line.oldLine);
        if (line.newLine !== null) cached.RIGHT.add(line.newLine);
      }
    }
    visibleCache.set(file, cached);
  }
  return cached[side];
}

/** True when the file has at least one line in the diff. Binary files and pure renames have none. */
export function hasLines(file: DiffFile): boolean {
  return file.hunks.some((hunk) => hunk.lines.length > 0);
}

/**
 * Where a hunk starts and ends in each file, counted from 1; an end is the line
 * after its last. A hunk with no lines of a file names, in its header, the line
 * before the place where it sits.
 */
export function hunkBounds(hunk: DiffHunk): {
  oldFirst: number;
  newFirst: number;
  oldEnd: number;
  newEnd: number;
} {
  const oldFirst = hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart;
  const newFirst = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart;
  return { oldFirst, newFirst, oldEnd: oldFirst + hunk.oldLines, newEnd: newFirst + hunk.newLines };
}

function isValidRange(startLine: number, endLine: number): boolean {
  return (
    Number.isInteger(startLine) &&
    Number.isInteger(endLine) &&
    startLine >= 1 &&
    endLine >= startLine
  );
}

/**
 * The diff lines inside a range, in diff order, ignoring the parts of the
 * range that no hunk shows.
 *
 * A LEFT range covers the old-side lines numbered startLine..endLine: context
 * and removed lines.
 *
 * A RIGHT range covers the new-side lines numbered startLine..endLine, context
 * and added, plus the removed lines that travel with them: a removed line
 * belongs to the next new-side line in its hunk, or to the previous one when
 * the removal ends the hunk. A removed line in a hunk with no new-side line at
 * all (a deleted file) can only be reached by a LEFT range.
 */
export function linesInRange(
  file: DiffFile,
  side: DiffSide,
  startLine: number,
  endLine: number,
): DiffLine[] {
  const out: DiffLine[] = [];
  const inRange = (n: number | null) => n !== null && n >= startLine && n <= endLine;

  for (const hunk of file.hunks) {
    if (side === "LEFT") {
      for (const line of hunk.lines) if (inRange(line.oldLine)) out.push(line);
      continue;
    }
    // Removed lines wait here until the next new-side line decides where they go.
    let pending: DiffLine[] = [];
    let lastNewLine: number | null = null;
    for (const line of hunk.lines) {
      if (line.newLine === null) {
        pending.push(line);
        continue;
      }
      if (inRange(line.newLine)) out.push(...pending, line);
      pending = [];
      lastNewLine = line.newLine;
    }
    // The removal ends the hunk: it travels with the last new-side line before it.
    if (pending.length > 0 && inRange(lastNewLine)) out.push(...pending);
  }
  return out;
}

/**
 * The diff lines a range covers, or an error naming the first line of the
 * range that is not visible in the diff.
 *
 * Every line number from startLine to endLine must be shown by a hunk on the
 * given side, so a range cannot bridge the gap between two hunks. See
 * linesInRange for which lines a range covers.
 */
export function resolveRange(
  file: DiffFile,
  side: DiffSide,
  startLine: number,
  endLine: number,
): ResolveRangeResult {
  if (!isValidRange(startLine, endLine)) {
    return {
      ok: false,
      reason: "invalid-range",
      line: null,
      missing: [],
      message: `A range needs whole numbers with 1 <= startLine <= endLine (got ${startLine}..${endLine}).`,
    };
  }
  const visible = visibleLineNumbers(file, side);
  const missing: number[] = [];
  // Stops after a few misses, so a huge range costs no more than the file's own size.
  for (let n = startLine; n <= endLine && missing.length < MAX_MISSING_REPORTED; n++) {
    if (!visible.has(n)) missing.push(n);
  }
  const first = missing[0];
  if (first !== undefined) {
    return {
      ok: false,
      reason: "not-visible",
      line: first,
      missing,
      message: `${side} line ${first} of ${file.path} is not visible in the diff.`,
    };
  }
  return { ok: true, lines: linesInRange(file, side, startLine, endLine) };
}
