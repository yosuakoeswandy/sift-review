// The lines of a file that its diff leaves out: those before each hunk and
// after the last one. They are read from the server when the person first asks
// for some, and shown as unchanged lines between the hunks.

import type { DiffFile, DiffHunk, DiffLine, RepoRef } from "@sift/api-types";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { api } from "@/lib/api";

/** How many lines one press of "Expand up" or "Expand down" adds. */
export const EXPAND_STEP = 20;

/** The lines left out before a hunk, or after the last one. */
export interface Gap {
  /** The hunk below it; null after the last hunk. */
  hunk: DiffHunk | null;
  /** Whether a hunk is above it. */
  hunkAbove: boolean;
  /** The number of its first line in the new file. */
  newFirst: number;
  /** How far the old file's numbers are behind the new file's here. */
  offset: number;
  /** How many lines it has; null after the last hunk, where as a rule only the file itself says. */
  size: number | null;
}

/** How much of a gap is shown: lines from its start, under the hunk above, and from its end. */
export interface GapShown {
  top: number;
  bottom: number;
}

/** What is shown of each gap, by its place in `gapsOf`. */
export type Shown = ReadonlyMap<number, GapShown>;

export type ExpandDirection = "up" | "down" | "all";

const NOTHING: Shown = new Map();

/** A file whose diff leaves lines out. An added or deleted file is whole in its diff. */
export function isExpandable(file: DiffFile): boolean {
  return (
    !file.binary && file.hunks.length > 0 && file.status !== "added" && file.status !== "deleted"
  );
}

/** Where a hunk starts and ends in each file. With no lines of a file, its header names the line before. */
function bounds(hunk: DiffHunk) {
  const oldFirst = hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart;
  const newFirst = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart;
  return { oldFirst, newFirst, oldEnd: oldFirst + hunk.oldLines, newEnd: newFirst + hunk.newLines };
}

/** The gaps of a file: one before each hunk, in order, and one after the last. */
export function gapsOf(file: DiffFile): Gap[] {
  const gaps: Gap[] = [];
  let oldNext = 1;
  let newNext = 1;
  for (const hunk of file.hunks) {
    const { newFirst, oldEnd, newEnd } = bounds(hunk);
    gaps.push({
      hunk,
      hunkAbove: gaps.length > 0,
      newFirst: newNext,
      offset: newNext - oldNext,
      size: Math.max(0, newFirst - newNext),
    });
    oldNext = oldEnd;
    newNext = newEnd;
  }
  // A diff marks a last line that has no line ending: then the file ends with its last hunk.
  const last = file.hunks.at(-1)?.lines.findLast((line) => line.newLine !== null);
  gaps.push({
    hunk: null,
    hunkAbove: gaps.length > 0,
    newFirst: newNext,
    offset: newNext - oldNext,
    size: last?.noNewline ? 0 : null,
  });
  return gaps;
}

/** Whether these are the lines of the file the diff is of: every line of the diff is where it says. */
export function matchesDiff(file: DiffFile, text: readonly string[]): boolean {
  return file.hunks.every((hunk) =>
    hunk.lines.every((line) => line.newLine === null || text[line.newLine - 1] === line.text),
  );
}

/** The lines of each gap, as unchanged lines of the diff. */
export function gapLines(gaps: readonly Gap[], text: readonly string[]): DiffLine[][] {
  return gaps.map(({ newFirst, offset, size }) => {
    const end = size === null ? text.length + 1 : newFirst + size;
    const lines: DiffLine[] = [];
    for (let newLine = newFirst; newLine < end; newLine++) {
      lines.push({
        kind: "context",
        oldLine: newLine - offset,
        newLine,
        text: text[newLine - 1] ?? "",
      });
    }
    return lines;
  });
}

/** What is shown of a gap after one more press. */
export function expandGap(shown: GapShown | undefined, direction: ExpandDirection): GapShown {
  const { top, bottom } = shown ?? { top: 0, bottom: 0 };
  if (direction === "all") return { top: Infinity, bottom: 0 };
  return direction === "down"
    ? { top: top + EXPAND_STEP, bottom }
    : { top, bottom: bottom + EXPAND_STEP };
}

/** How many lines of a gap are shown at each end, and how many are still hidden. */
export function gapParts(size: number, shown: GapShown | undefined) {
  const top = Math.min(shown?.top ?? 0, size);
  const bottom = Math.min(shown?.bottom ?? 0, size - top);
  return { top, bottom, hidden: size - top - bottom };
}

/** The header of a hunk with `above` more lines shown before it. */
export function hunkHeaderText(hunk: DiffHunk, above = 0): string {
  const { oldFirst, newFirst } = bounds(hunk);
  if (above === 0) {
    return `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@ ${hunk.section}`;
  }
  // The enclosing function it named is that of the hunk's own first line.
  return `@@ -${oldFirst - above},${hunk.oldLines + above} +${newFirst - above},${hunk.newLines + above} @@`;
}

export interface Expansion {
  /** False for a file with nothing left out, or shown where its commit is not known. */
  available: boolean;
  gaps: readonly Gap[];
  shown: Shown;
  /** The lines of each gap once the file is read; null until then. */
  lines: readonly DiffLine[][] | null;
  /** True while the file is being read. */
  loading: boolean;
  /** Why the file could not be read. */
  error: string | null;
  /** True when every line of the file is shown. */
  complete: boolean;
  expand: (gap: number, direction: ExpandDirection) => void;
  expandAll: () => void;
  collapse: () => void;
}

const NOT_THIS_FILE = "GitHub's copy of this file is not the one this diff is of.";

/**
 * The lines around the hunks of a file.
 * @param sha the commit the diff's new side is of
 */
export function useExpansion(file: DiffFile, repo: RepoRef, sha: string): Expansion {
  const available = isExpandable(file);
  // What is shown belongs to one diff of the file: a push starts over.
  const [state, setState] = useState<{ file: DiffFile; shown: Shown }>({ file, shown: NOTHING });
  const shown = state.file === file ? state.shown : NOTHING;
  const wanted = available && shown.size > 0;
  const { owner, name } = repo;
  const query = useQuery({
    queryKey: ["file-lines", `${owner}/${name}`.toLowerCase(), sha, file.path],
    queryFn: () => api.fileLines({ owner, name }, sha, file.path),
    enabled: wanted,
    // A file at a commit never changes.
    staleTime: Infinity,
    retry: false,
  });
  const gaps = useMemo(() => gapsOf(file), [file]);
  const text = query.data?.lines;
  const matches = useMemo(() => text === undefined || matchesDiff(file, text), [file, text]);
  const lines = useMemo(
    () => (text !== undefined && matches ? gapLines(gaps, text) : null),
    [gaps, text, matches],
  );
  const { isError, refetch } = query;
  const set = useCallback(
    (change: (shown: Shown) => Shown) => {
      setState((current) => ({
        file,
        shown: change(current.file === file ? current.shown : NOTHING),
      }));
      // Asking again after a failure tries again.
      if (isError) void refetch();
    },
    [file, isError, refetch],
  );
  const expand = useCallback(
    (gap: number, direction: ExpandDirection) =>
      set((current) => new Map(current).set(gap, expandGap(current.get(gap), direction))),
    [set],
  );
  const expandAll = useCallback(
    () => set(() => new Map(gaps.map((_gap, index) => [index, expandGap(undefined, "all")]))),
    [set, gaps],
  );
  const collapse = useCallback(() => setState({ file, shown: NOTHING }), [file]);
  const complete =
    lines !== null &&
    lines.every((all, index) => gapParts(all.length, shown.get(index)).hidden === 0);
  return {
    available,
    gaps,
    shown,
    lines,
    loading: wanted && query.isFetching,
    error: !wanted ? null : query.error ? query.error.message : matches ? null : NOT_THIS_FILE,
    complete,
    expand,
    expandAll,
    collapse,
  };
}
