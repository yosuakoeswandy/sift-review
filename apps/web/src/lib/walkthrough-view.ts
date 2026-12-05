// What "Files changed, walkthrough" draws and where, worked out from the diff
// and the triage. No React in here; every line range goes through @sift/diff.
//
// The validator guarantees that every changed line is placed and that every
// anchor and repeat has a slice. Nothing in here relies on it: what has no
// place is counted and listed, so the page can say so.

import type { Attention, DiffLine, ReviewThread, Triage } from "@sift/api-types";
import { hasLines, resolveRange } from "@sift/diff";
import { ATTENTION_LEVELS } from "@sift/schema";
import {
  isOnSide,
  isTargetLine,
  OPEN_LIMIT,
  type FileView,
  type FocusBand,
  type LineNotes,
} from "@/lib/files-view";
import { rangeText, type AnchorView, type DecisionView, type FilesTarget } from "@/lib/pr-view";

type Walkthrough = NonNullable<Triage["walkthrough"]>;
type SliceData = Walkthrough["flows"][number]["steps"][number]["slices"][number];

/** A step, or a supporting group, as another part of the page names it. */
export interface StepRef {
  id: string;
  /** Null for a supporting group. */
  number: number | null;
  title: string;
}

/** A decision card in a slice. */
export interface SliceCard {
  view: DecisionView;
  /** Its place among all cards of the walkthrough, counted from 0. */
  position: number;
  /** The anchors that this card is not at. */
  elsewhere: readonly AnchorView[];
}

export interface SliceView {
  /** Identifies it among all slices. */
  key: string;
  /** The step or group it is in. */
  stepId: string;
  /** The file as file order has it; null when the diff does not have it. */
  fileView: FileView | null;
  path: string;
  /** "line 37" or "old lines 1–10"; null for a file without lines. */
  linesText: string | null;
  lines: readonly DiffLine[];
  attention: Attention;
  note: string | null;
  isTest: boolean;
  repeat: boolean;
  /** For a repeat: where its lines are shown in full; null when nowhere. */
  shownIn: StepRef | null;
  /** When the lines of its file are split over several slices. Never for a repeat. */
  part: { number: number; total: number } | null;
  /** Zero for a repeat. */
  additions: number;
  deletions: number;
  /** Markers and focus ranges of its lines. Cards are in `cards`. */
  notes: LineNotes;
  cards: ReadonlyMap<DiffLine, readonly SliceCard[]>;
  cardCount: number;
  threadCount: number;
  /** Why there are no lines to show; null when there are some. */
  noLines: string | null;
  startsOpen: boolean;
}

/** A supporting group; the part of a step that the two have in common. */
export interface GroupView extends StepRef {
  note: string;
  attention: Attention;
  additions: number;
  deletions: number;
  slices: readonly SliceView[];
}

export interface StepView extends GroupView {
  number: number;
  layer: string | null;
  untested: string | null;
  /** `step` is null when the walkthrough has no such step. */
  from: { step: StepRef | null; text: string; symbol: string } | null;
  /** How many decisions have a card in it. */
  decisions: number;
}

export interface FlowView {
  id: string;
  title: string;
  summary: string;
  additions: number;
  deletions: number;
  steps: readonly StepView[];
}

export interface Coverage {
  /** Changed lines of the diff. */
  changed: number;
  /** Those that are in a slice that is not a repeat. */
  placed: number;
  repeats: number;
  /** Files with changed lines that are not placed, or without lines and in no slice. */
  unplaced: readonly { path: string; lines: number }[];
}

/** Where a decision's card is. */
export interface SliceCardPlace {
  decisionId: string;
  slice: SliceView;
}

export interface WalkthroughView {
  orderingNote: string;
  flows: readonly FlowView[];
  supporting: readonly GroupView[];
  coverage: Coverage;
  /** All decision cards, in reading order. */
  cards: readonly SliceCardPlace[];
  /** Decisions with an anchor that no slice of a step contains. */
  unplacedDecisions: readonly DecisionView[];
  /** Threads on lines that no slice shows. */
  unplacedThreads: readonly ReviewThread[];
  /** Which card an anchor is at. */
  anchors: readonly { anchor: AnchorView; position: number }[];
}

/** Every slice, in reading order. */
export function allSlices({ flows, supporting }: WalkthroughView): SliceView[] {
  return [...flows.flatMap((flow) => flow.steps), ...supporting].flatMap((step) => step.slices);
}

export const cardId = (position: number) => `walkthrough-card-${position}`;
// An id is whatever the agent wrote; an element's id may not have spaces.
export const sliceId = (key: string) => `slice-${encodeURIComponent(key)}`;
export const stepId = (id: string) => `step-${encodeURIComponent(id)}`;

/** What to show for the walkthrough of a triage; null when it has none. */
export function walkthroughView(
  triage: Triage,
  /** Of the triaged diff, in its order. */
  files: readonly FileView[],
  decisions: readonly DecisionView[],
): WalkthroughView | null {
  const { walkthrough } = triage;
  if (!walkthrough) return null;

  const flowSteps = walkthrough.flows.flatMap((flow) => flow.steps);
  const refs = new Map<string, StepRef>();
  flowSteps.forEach(({ id, title }, index) => refs.set(id, { id, number: index + 1, title }));
  for (const { id, title } of walkthrough.supporting) refs.set(id, { id, number: null, title });
  const refOf = (id: string): StepRef => refs.get(id) ?? { id, number: null, title: "" };

  // The slices, as far as each can be worked out without the others.
  const byPath = new Map(files.map((view) => [view.file.path, view]));
  const tests = new Set(
    triage.files.filter((file) => file.category === "test").map((file) => file.path),
  );
  const drafts = [
    ...flowSteps.flatMap((step) => step.slices.map((slice, i) => draft(step.id, i, slice, true))),
    ...walkthrough.supporting.flatMap((group) =>
      group.slices.map((slice, i) =>
        draft(group.id, i, { ...slice, attention: "skim-or-skip", repeat: undefined }, false),
      ),
    ),
  ];
  function draft(step: string, index: number, data: SliceData, inFlow: boolean): Draft {
    const { path, side, startLine, endLine } = data;
    const view = byPath.get(path) ?? null;
    let lines: DiffLine[] = [];
    if (view && side !== undefined && startLine !== undefined && endLine !== undefined) {
      const range = resolveRange(view.file, side, startLine, endLine);
      if (range.ok) lines = range.lines;
    }
    return { key: `${step}-${index}`, stepId: step, data, view, lines, inFlow };
  }

  // Cards: one for each slice that holds an anchor of the decision, at the later one.
  const unplacedDecisions: DecisionView[] = [];
  const cardLines = new Map<Draft, Map<DecisionView, { at: number; anchors: AnchorView[] }>>();
  for (const view of decisions) {
    let missing = false;
    for (const anchor of view.anchors) {
      const home = narrowest(drafts, anchor);
      if (!home) {
        missing = true;
        continue;
      }
      const here = cardLines.get(home) ?? new Map<DecisionView, never>();
      cardLines.set(home, here);
      const at = Math.max(...anchor.lines.map((line) => home.lines.indexOf(line)));
      const card = here.get(view);
      here.set(view, {
        at: Math.max(at, card?.at ?? -1),
        anchors: [...(card?.anchors ?? []), anchor],
      });
    }
    if (missing) unplacedDecisions.push(view);
  }

  const counted = drafts.filter((one) => !one.data.repeat);
  const partTotals = new Map<string, number>();
  for (const { data } of counted) {
    partTotals.set(data.path, (partTotals.get(data.path) ?? 0) + 1);
  }
  const partNumbers = new Map<string, number>();
  let linesAtStart = 0;
  for (const { data, lines } of drafts) {
    if (data.attention !== "skim-or-skip") linesAtStart += lines.length;
  }

  const cards: SliceCardPlace[] = [];
  const anchors: { anchor: AnchorView; position: number }[] = [];
  const slices = Map.groupBy(
    drafts.map((one): SliceView => {
      const { key, data, view, lines } = one;
      const { path, side, startLine, endLine, attention } = data;
      const repeat = data.repeat === true;
      const total = partTotals.get(path) ?? 0;
      const number = (partNumbers.get(path) ?? 0) + 1;
      if (!repeat) partNumbers.set(path, number);

      const here = new Map<DiffLine, SliceCard[]>();
      const found = [...(cardLines.get(one) ?? [])].sort(
        ([a, { at: first }], [b, { at: second }]) => first - second || a.number - b.number,
      );
      const firstCard = cards.length;
      found.forEach(([decision, { at, anchors: own }], index) => {
        const position = firstCard + index;
        const line = lines[at];
        if (!line) return;
        const elsewhere = decision.anchors.filter((anchor) => !own.includes(anchor));
        push(here, line, { view: decision, position, elsewhere });
        for (const anchor of own) anchors.push({ anchor, position });
      });
      const notes = notesOf(view, lines);
      let threadCount = 0;
      for (const list of notes.threads.values()) threadCount += list.length;
      const slice: SliceView = {
        key,
        stepId: one.stepId,
        fileView: view,
        path,
        linesText:
          side !== undefined && startLine !== undefined && endLine !== undefined
            ? rangeText(side, startLine, endLine)
            : null,
        lines,
        attention,
        note: data.note ?? null,
        isTest: tests.has(path),
        repeat,
        shownIn: repeat ? shownIn(one, counted, refOf) : null,
        part: !repeat && total > 1 ? { number, total } : null,
        ...(repeat ? { additions: 0, deletions: 0 } : countLines(lines)),
        notes,
        cards: here,
        cardCount: found.length,
        threadCount,
        noLines: lines.length > 0 ? null : (view?.noLines ?? "These lines are not in the diff."),
        startsOpen: attention !== "skim-or-skip" && linesAtStart <= OPEN_LIMIT,
      };
      for (const [decision] of found) cards.push({ decisionId: decision.decision.id, slice });
      return slice;
    }),
    (slice) => slice.stepId,
  );

  const group = (id: string): Pick<GroupView, "slices" | "additions" | "deletions"> => {
    const own = slices.get(id) ?? [];
    return { slices: own, ...sum(own) };
  };
  const step = (data: (typeof flowSteps)[number]): StepView => {
    const { id, title, note, layer, untested, from } = data;
    const own = group(id);
    return {
      ...own,
      id,
      number: refOf(id).number ?? 0,
      title,
      note,
      layer: layer ?? null,
      untested: untested ?? null,
      from: from
        ? { step: refs.get(from.step) ?? null, text: from.text, symbol: from.symbol }
        : null,
      attention: highest(own.slices),
      decisions: new Set(
        own.slices.flatMap((slice) =>
          [...slice.cards.values()].flat().map((card) => card.view.decision.id),
        ),
      ).size,
    };
  };

  return {
    orderingNote: walkthrough.orderingNote,
    flows: walkthrough.flows.map(({ id, title, summary, steps }) => {
      const views = steps.map(step);
      return { id, title, summary, steps: views, ...sum(views) };
    }),
    supporting: walkthrough.supporting.map(({ id, title, note }) => ({
      ...group(id),
      id,
      number: null,
      title,
      note,
      attention: "skim-or-skip",
    })),
    coverage: coverageOf(files, drafts),
    cards,
    unplacedDecisions,
    unplacedThreads: unplacedThreads(files, drafts),
    anchors,
  };
}

/** A slice on its way to becoming a SliceView. */
interface Draft {
  key: string;
  stepId: string;
  data: SliceData;
  view: FileView | null;
  lines: readonly DiffLine[];
  /** In a step, not in a supporting group. */
  inFlow: boolean;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

const contains = (slice: Draft, lines: readonly DiffLine[]) =>
  lines.length > 0 && lines.every((line) => slice.lines.includes(line));

/**
 * The slice of a step that an anchor's card goes to. Of equally narrow ones
 * the one that is not a repeat, then the first.
 */
function narrowest(drafts: readonly Draft[], anchor: AnchorView): Draft | null {
  const named = anchor.lines.filter((line) => isOnSide(line, anchor.side));
  let best: Draft | null = null;
  for (const one of drafts) {
    if (!one.inFlow || one.data.path !== anchor.path || !contains(one, named)) continue;
    const wider = best ? best.lines.length - one.lines.length : 1;
    if (wider > 0 || (wider === 0 && best?.data.repeat && !one.data.repeat)) best = one;
  }
  return best;
}

/** The step that shows a repeat's lines in full; it is another one than the repeat is in. */
function shownIn(
  repeat: Draft,
  counted: readonly Draft[],
  refOf: (id: string) => StepRef,
): StepRef | null {
  const homes = counted.filter(
    (one) =>
      one.data.path === repeat.data.path &&
      (repeat.lines.length === 0 ? one.lines.length === 0 : contains(one, repeat.lines)),
  );
  const home = homes.find((one) => one.stepId !== repeat.stepId) ?? homes[0];
  return home ? refOf(home.stepId) : null;
}

function notesOf(view: FileView | null, lines: readonly DiffLine[]): LineNotes {
  const pick = <V>(map: ReadonlyMap<DiffLine, V> | undefined) => {
    const out = new Map<DiffLine, V>();
    for (const line of lines) {
      const value = map?.get(line);
      if (value !== undefined) out.set(line, value);
    }
    return out;
  };
  const focus = pick(view?.notes.focus);
  // A range can start in another slice, or in none: its note is at its first line in each.
  const focusStart = new Map<DiffLine, FocusBand[]>();
  const seen = new Set<FocusBand>();
  for (const [line, bands] of focus) {
    for (const band of bands) {
      if (seen.has(band)) continue;
      seen.add(band);
      push(focusStart, line, band);
    }
  }
  return {
    marks: pick(view?.notes.marks),
    focus,
    focusStart,
    cards: new Map(),
    threads: pick(view?.notes.threads),
    drafts: pick(view?.notes.drafts),
  };
}

function countLines(lines: readonly DiffLine[]) {
  return {
    additions: lines.filter((line) => line.kind === "add").length,
    deletions: lines.filter((line) => line.kind === "del").length,
  };
}

function sum(parts: readonly { additions: number; deletions: number }[]) {
  let additions = 0;
  let deletions = 0;
  for (const part of parts) {
    additions += part.additions;
    deletions += part.deletions;
  }
  return { additions, deletions };
}

/** The highest attention among the slices that are not repeats; among all, when all are. */
function highest(slices: readonly SliceView[]): Attention {
  const own = slices.filter((slice) => !slice.repeat);
  const of = new Set((own.length > 0 ? own : slices).map((slice) => slice.attention));
  return ATTENTION_LEVELS.find((level) => of.has(level)) ?? "skim-or-skip";
}

function coverageOf(files: readonly FileView[], drafts: readonly Draft[]): Coverage {
  const counted = drafts.filter((one) => !one.data.repeat);
  const placedLines = new Set(counted.flatMap((one) => one.lines));
  const placedPaths = new Set(counted.map((one) => one.data.path));
  const coverage = { changed: 0, placed: 0, repeats: drafts.length - counted.length };
  const unplaced: { path: string; lines: number }[] = [];
  for (const { file } of files) {
    let missing = 0;
    for (const line of file.hunks.flatMap((hunk) => hunk.lines)) {
      if (line.kind === "context") continue;
      coverage.changed++;
      if (placedLines.has(line)) coverage.placed++;
      else missing++;
    }
    const gone = !hasLines(file) && !placedPaths.has(file.path);
    if (missing > 0 || gone) unplaced.push({ path: file.path, lines: missing });
  }
  return { ...coverage, unplaced };
}

function unplacedThreads(files: readonly FileView[], drafts: readonly Draft[]): ReviewThread[] {
  const shown = new Set(drafts.flatMap((one) => one.lines));
  return files.flatMap(({ notes, looseThreads }) => [
    ...looseThreads,
    ...[...notes.threads].flatMap(([line, list]) => (shown.has(line) ? [] : list)),
  ]);
}

// ---------------------------------------------------------------------------
// A place that the address names

export interface WalkthroughPlace {
  slice: SliceView;
  /** The card to go to, when the place is a decision's. */
  card: number | null;
}

/** Where the walkthrough has a file or a line; null when it does not show it. */
export function placeOf(walk: WalkthroughView, target: FilesTarget): WalkthroughPlace | null {
  const { path, line } = target;
  const slices = allSlices(walk).filter((slice) => slice.path === path);
  if (!line) {
    const slice = slices.find((one) => !one.repeat);
    return slice ? { slice, card: null } : null;
  }
  const named = walk.anchors.find(
    ({ anchor }) =>
      anchor.path === path && anchor.side === line.side && anchor.endLine === line.number,
  );
  const card = named && walk.cards[named.position];
  if (named && card) return { slice: card.slice, card: named.position };
  const holding = slices.filter((slice) => slice.lines.some((one) => isTargetLine(one, target)));
  const slice = holding.find((one) => !one.repeat) ?? holding[0];
  return slice ? { slice, card: null } : null;
}
