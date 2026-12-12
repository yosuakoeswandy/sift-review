// Syntax colours for the lines of a diff. A diff holds only pieces of a file, so
// each run of consecutive lines is highlighted as two pieces of code: the old
// side (unchanged and removed lines) and the new side (unchanged and added
// lines). A string or comment that opens before the run starts is not known to
// the highlighter; GitHub's files view, which reads the whole file, has no such gap.

import type { DiffLine } from "@sift/api-types";
import { useEffect, useState } from "react";

/** A piece of a line and its colour in each theme; no colour keeps the page's text colour. */
export interface CodeToken {
  text: string;
  light?: string;
  dark?: string;
}

/** A diff larger than this is left plain, so that a large file stays quick to open. */
export const MAX_HIGHLIGHTED_LINES = 4000;

/**
 * Splits lines into runs that follow each other in both files: a new run starts
 * where the numbers jump, as between two hunks.
 */
export function runsOf(lines: readonly DiffLine[]): DiffLine[][] {
  const runs: DiffLine[][] = [];
  let run: DiffLine[] = [];
  let old: number | null = null;
  let next: number | null = null;
  for (const line of lines) {
    const jumps =
      (line.oldLine !== null && old !== null && line.oldLine !== old + 1) ||
      (line.newLine !== null && next !== null && line.newLine !== next + 1);
    if (jumps && run.length > 0) {
      runs.push(run);
      run = [];
      old = next = null;
    }
    run.push(line);
    if (line.oldLine !== null) old = line.oldLine;
    if (line.newLine !== null) next = line.newLine;
  }
  if (run.length > 0) runs.push(run);
  return runs;
}

/** Tokens of each line that has been highlighted; null for a line left plain. */
const done = new WeakMap<DiffLine, readonly CodeToken[] | null>();
const pending = new WeakMap<DiffLine, Promise<void>>();

async function highlightRun(run: readonly DiffLine[], language: string) {
  const { tokenize } = await import("@/lib/highlighter");
  const sides = [
    run.filter((line) => line.kind !== "add"),
    run.filter((line) => line.kind !== "del"),
  ];
  for (const [index, side] of sides.entries()) {
    const tokens = await tokenize(side.map((line) => line.text).join("\n"), language);
    side.forEach((line, at) => {
      // An unchanged line is in both sides; it takes the colours of the new one.
      if (index === 0 && line.kind === "context") return;
      const pieces = tokens[at] ?? [];
      // Never show text other than the diff's: anything that does not add up stays plain.
      done.set(line, pieces.map((piece) => piece.text).join("") === line.text ? pieces : null);
    });
  }
}

function start(lines: readonly DiffLine[], path: string): Promise<void>[] {
  const waits = new Set<Promise<void>>();
  const todo = lines.filter((line) => !done.has(line));
  if (todo.length === 0) return [];
  for (const line of todo) {
    const wait = pending.get(line);
    if (wait) waits.add(wait);
  }
  const fresh = todo.filter((line) => !pending.has(line));
  if (fresh.length === 0) return [...waits];
  const plain = () => fresh.forEach((line) => done.set(line, null));
  const work = (async () => {
    const { languageOf } = await import("@/lib/highlighter");
    const language = languageOf(path);
    if (!language || lines.length > MAX_HIGHLIGHTED_LINES) return plain();
    for (const run of runsOf(fresh)) await highlightRun(run, language);
  })()
    .catch(plain)
    .finally(() => fresh.forEach((line) => pending.delete(line)));
  for (const line of fresh) pending.set(line, work);
  waits.add(work);
  return [...waits];
}

/**
 * The tokens of a line, once highlighted. Lines show as plain text until their
 * colours are ready, and stay plain in a file of an unknown language.
 */
export function useHighlight(
  lines: readonly DiffLine[],
  path: string | undefined,
): (line: DiffLine) => readonly CodeToken[] | null {
  const [, setVersion] = useState(0);
  useEffect(() => {
    if (path === undefined) return;
    const waits = start(lines, path);
    if (waits.length === 0) return;
    let live = true;
    void Promise.all(waits).then(() => live && setVersion((version) => version + 1));
    return () => {
      live = false;
    };
  }, [lines, path]);
  return (line) => (path === undefined ? null : (done.get(line) ?? null));
}
