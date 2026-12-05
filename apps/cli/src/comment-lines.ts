// Which diff lines a comment is on, worked out the one way that the validator
// and the pages also use.

import type { DiffFile, DiffLine } from "@sift/diff";
import { resolveRange } from "@sift/diff";
import type { CommentPlace } from "@sift/github";

/** The first line of a range as GitHub takes it: null for a range of one line. */
export const singleLineStart = (startLine: number | null, line: number): number | null =>
  startLine !== null && startLine < line ? startLine : null;

/**
 * The lines of the diff that a comment covers: an empty list for a comment
 * on a file of the diff as a whole. Null when the diff does not show them.
 */
export function commentLines(files: readonly DiffFile[], place: CommentPlace): DiffLine[] | null {
  const file = files.find((one) => one.path === place.path);
  if (!file) return null;
  if (place.line === null) return [];
  const range = resolveRange(file, place.side, place.startLine ?? place.line, place.line);
  return range.ok ? range.lines : null;
}

/** The parts of a line that must not change under a comment. */
export interface KeptLine {
  kind: DiffLine["kind"];
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export const keptLines = (lines: readonly DiffLine[]): KeptLine[] =>
  lines.map(({ kind, oldLine, newLine, text }) => ({ kind, oldLine, newLine, text }));

/** Whether the lines are the same, at the same numbers, as when the comment was written. */
export function sameLines(now: readonly DiffLine[] | null, before: readonly KeptLine[]): boolean {
  if (now === null || now.length !== before.length || before.length === 0) return false;
  return now.every((line, index) => {
    const kept = before[index];
    return (
      kept !== undefined &&
      line.kind === kept.kind &&
      line.oldLine === kept.oldLine &&
      line.newLine === kept.newLine &&
      line.text === kept.text
    );
  });
}
