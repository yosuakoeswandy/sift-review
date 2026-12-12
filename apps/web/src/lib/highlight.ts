// Syntax colours for the lines of a diff. A diff holds only pieces of a file, so
// each run of consecutive lines is highlighted as two pieces of code: the old
// side (unchanged and removed lines) and the new side (unchanged and added
// lines). A string or comment that opens before the run starts is not known to
// the highlighter; GitHub's files view, which reads the whole file, has no such gap.

import type { DiffLine } from "@sift/api-types";
import { useEffect, useMemo, useState } from "react";

/** A piece of a line and its colour in each theme; no colour keeps the page's text colour. */
export interface CodeToken {
  text: string;
  light?: string;
  dark?: string;
}

/** A run of lines longer than this is left plain, so that a large hunk stays quick to open. */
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

/** A run that has been highlighted, or is being highlighted. */
interface RunState {
  lines: readonly DiffLine[];
  /** The tokens of each line once ready; a line without any stays plain. */
  tokens?: Map<DiffLine, readonly CodeToken[] | null>;
  work?: Promise<void>;
}

/**
 * Runs under their first line. The colours of a line depend on the lines before
 * it in its run, so they are kept per run: a decision card that shows two lines
 * of a hunk does not decide the colours of those lines in the whole hunk.
 */
const cache = new WeakMap<DiffLine, RunState[]>();

function stateOf(run: readonly DiffLine[]): RunState | undefined {
  const [first] = run;
  if (!first) return undefined;
  return cache
    .get(first)
    ?.find(
      (state) =>
        state.lines.length === run.length && state.lines.every((line, at) => line === run[at]),
    );
}

async function highlightRun(run: readonly DiffLine[], path: string) {
  const done = new Map<DiffLine, readonly CodeToken[] | null>();
  const { languageOf, tokenize } = await import("@/lib/highlighter");
  const language = languageOf(path);
  if (!language || run.length > MAX_HIGHLIGHTED_LINES) return done;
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
  return done;
}

/** Starts the runs not yet highlighted, and returns what is still to finish. */
function start(runs: readonly DiffLine[][], path: string): Promise<void>[] {
  const waits: Promise<void>[] = [];
  for (const run of runs) {
    let state = stateOf(run);
    if (!state) {
      const created: RunState = { lines: run };
      created.work = highlightRun(run, path).then(
        (tokens) => {
          created.tokens = tokens;
          created.work = undefined;
        },
        () => {
          // Forgotten, so that the run is tried again the next time it is shown.
          const states = cache.get(run[0] as DiffLine) ?? [];
          states.splice(states.indexOf(created), 1);
        },
      );
      const states = cache.get(run[0] as DiffLine);
      if (states) states.push(created);
      else cache.set(run[0] as DiffLine, [created]);
      state = created;
    }
    if (state.work) waits.push(state.work);
  }
  return waits;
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
  const runs = useMemo(() => (path === undefined ? [] : runsOf(lines)), [lines, path]);
  const tokens = new Map<DiffLine, readonly CodeToken[] | null>();
  let ready = true;
  for (const run of runs) {
    const done = stateOf(run)?.tokens;
    if (!done) ready = false;
    else for (const [line, pieces] of done) tokens.set(line, pieces);
  }
  useEffect(() => {
    if (path === undefined) return;
    const waits = start(runs, path);
    // With nothing to wait for, render again only when the runs finished elsewhere
    // between this render and now.
    if (waits.length === 0 && ready) return;
    let live = true;
    void Promise.all(waits).then(() => live && setVersion((version) => version + 1));
    return () => {
      live = false;
    };
  }, [runs, path, ready]);
  return (line) => tokens.get(line) ?? null;
}
