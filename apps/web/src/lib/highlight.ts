// Syntax colours for the lines of a diff. A diff holds only pieces of a file, so
// each run of consecutive lines is highlighted as two pieces of code: the old
// side (unchanged and removed lines) and the new side (unchanged and added
// lines). A string or comment that opens before the run starts is not known to
// the highlighter; GitHub's files view, which reads the whole file, has no such gap.

import type { DiffLine } from "@sift/api-types";
import { useEffect, useMemo, useState } from "react";
import { isOnSide } from "@/lib/files-view";

/** A piece of a line and its colour in each theme; no colour keeps the page's text colour. */
export interface CodeToken {
  text: string;
  light?: string;
  dark?: string;
}

/** A run of lines longer than this is left plain, so that a large hunk stays quick to open. */
const MAX_HIGHLIGHTED_LINES = 4000;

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
  /** Settles when the tokens are set, or when the run is forgotten after a failure. */
  work: Promise<void>;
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
  if (run.length > MAX_HIGHLIGHTED_LINES) return done;
  const { languageOf, tokenize } = await import("@/lib/highlighter");
  const language = languageOf(path);
  if (!language) return done;
  // Without removed lines, the old side adds no colours: its unchanged lines take the new side's.
  const sides = run.some((line) => line.kind === "del")
    ? [run.filter((line) => isOnSide(line, "LEFT")), run.filter((line) => isOnSide(line, "RIGHT"))]
    : [[], run];
  for (const [index, side] of sides.entries()) {
    if (side.length === 0) continue;
    // Gives the page a turn between pieces of work, so that a large diff does not hold it up.
    await new Promise((resolve) => setTimeout(resolve));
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
    const [first] = run;
    if (!first) continue;
    let state = stateOf(run);
    if (!state) {
      const states = cache.get(first) ?? [];
      cache.set(first, states);
      const created: RunState = {
        lines: run,
        work: highlightRun(run, path).then(
          (tokens) => {
            created.tokens = tokens;
          },
          () => {
            // Forgotten, so that the run is tried again the next time it is shown.
            states.splice(states.indexOf(created), 1);
          },
        ),
      };
      states.push(created);
      state = created;
    }
    if (!state.tokens) waits.push(state.work);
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
  const [version, setVersion] = useState(0);
  const runs = useMemo(() => (path === undefined ? [] : runsOf(lines)), [lines, path]);
  // Gathered again only when a run finishes, not on every render of the rows.
  const { tokens, ready } = useMemo(() => {
    const tokens = new Map<DiffLine, readonly CodeToken[] | null>();
    let ready = true;
    for (const run of runs) {
      const done = stateOf(run)?.tokens;
      if (!done) ready = false;
      else for (const [line, pieces] of done) tokens.set(line, pieces);
    }
    return { tokens, ready };
    // `version` changes when a run finishes, which this reads from outside React.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runs, version]);
  useEffect(() => {
    // Without a path there are no runs, and so nothing to do.
    if (ready || path === undefined) return;
    const waits = start(runs, path);
    // With nothing to wait for, the runs finished elsewhere between the render and
    // now; Promise.all of none still renders again.
    let live = true;
    void Promise.all(waits).then(() => live && setVersion((version) => version + 1));
    return () => {
      live = false;
    };
  }, [runs, path, ready]);
  return (line) => tokens.get(line) ?? null;
}
