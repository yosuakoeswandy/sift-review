// What "Files changed, by file" draws and where, worked out from the diff and
// the triage. No React in here; every line range goes through @sift/diff.
//
// Lines are identified by their DiffLine object, so a part of a file (a slice
// of the walkthrough) can be drawn with the same annotations as the whole.

import type {
  Attention,
  DiffFile,
  DraftComment,
  DiffLine,
  DiffSide,
  PrDiff,
  ReviewThread,
  Triage,
} from "@sift/api-types";
import { hasLines, resolveRange } from "@sift/diff";
import { baseName, rangeText, type DecisionView, type FilesTarget } from "@/lib/pr-view";

// ---------------------------------------------------------------------------
// The folder tree

export interface TreeFolder {
  kind: "folder";
  /** One folder's name, or several joined when each holds nothing but the next. */
  name: string;
  path: string;
  children: TreeNode[];
}
export interface TreeFile {
  kind: "file";
  name: string;
  path: string;
}
export type TreeNode = TreeFolder | TreeFile;

interface Folder {
  folders: Map<string, Folder>;
  files: TreeFile[];
}

const byPath = (a: { path: string }, b: { path: string }) =>
  a.path < b.path ? -1 : a.path > b.path ? 1 : 0;

/** Folders in path order, then files, at every level. */
export function fileTree(paths: readonly string[], filter = ""): TreeNode[] {
  const root: Folder = { folders: new Map(), files: [] };
  for (const path of filterPaths(paths, filter)) {
    let folder = root;
    const parts = path.split("/");
    for (const part of parts.slice(0, -1)) {
      let next = folder.folders.get(part);
      if (!next) {
        next = { folders: new Map(), files: [] };
        folder.folders.set(part, next);
      }
      folder = next;
    }
    folder.files.push({ kind: "file", name: baseName(path), path });
  }
  return nodesOf(root, "");
}

function nodesOf(folder: Folder, prefix: string): TreeNode[] {
  const folders = [...folder.folders].map(([first, start]): TreeFolder => {
    let name = first;
    let inner = start;
    for (;;) {
      const [only, ...others] = inner.folders;
      if (!only || others.length > 0 || inner.files.length > 0) break;
      name += `/${only[0]}`;
      inner = only[1];
    }
    const path = prefix + name;
    return { kind: "folder", name, path, children: nodesOf(inner, `${path}/`) };
  });
  return [...folders.sort(byPath), ...folder.files.sort(byPath)];
}

export function filterPaths(paths: readonly string[], filter: string): string[] {
  const wanted = filter.trim().toLowerCase();
  return paths.filter((path) => path.toLowerCase().includes(wanted));
}

// ---------------------------------------------------------------------------
// What sits on which line

/** A decision's number beside a line its anchor names. */
export interface Mark {
  number: number;
  title: string;
  side: DiffSide;
}

/** A range the triage asks to look at. */
export interface FocusBand {
  side: DiffSide;
  note: string;
  /** "line 14" or "lines 36–46". */
  linesText: string;
}

/** Everything Sift and GitHub add to the lines of a file. */
export interface LineNotes {
  marks: ReadonlyMap<DiffLine, readonly Mark[]>;
  /** The ranges that cover a line. */
  focus: ReadonlyMap<DiffLine, readonly FocusBand[]>;
  /** The ranges whose first line it is, to show their notes there. */
  focusStart: ReadonlyMap<DiffLine, readonly FocusBand[]>;
  /** Decision cards under a line. */
  cards: ReadonlyMap<DiffLine, readonly DecisionView[]>;
  /** Review threads under a line. */
  threads: ReadonlyMap<DiffLine, readonly ReviewThread[]>;
  /** The person's comments waiting for the review, under their last line. */
  drafts: ReadonlyMap<DiffLine, readonly DraftComment[]>;
}

export interface FileView {
  file: DiffFile;
  /** Folders of the path with their last slash, then the rest. */
  folder: string;
  name: string;
  /** Null when the diff is not the one that was triaged. */
  attention: Attention | null;
  reason: string | null;
  notes: LineNotes;
  /** Threads of this file whose line is not in the diff. */
  looseThreads: readonly ReviewThread[];
  /** Why there are no lines to show; null when there are some. */
  noLines: string | null;
}

/** The line a comment of these lines goes under: the last of them. */
export function lastLineOf(file: DiffFile, side: DiffSide, line: number | null): DiffLine | null {
  if (line === null) return null;
  const range = resolveRange(file, side, line, line);
  return range.ok ? (range.lines.findLast((one) => isOnSide(one, side)) ?? null) : null;
}

/** A thread's place in this diff: the last of its lines. */
function threadLine(file: DiffFile, thread: ReviewThread): DiffLine | null {
  return thread.isOutdated ? null : lastLineOf(file, thread.side, thread.line);
}

/** Removed lines travel with a new-side range; they have no number on that side. */
export const isOnSide = (line: DiffLine, side: DiffSide) =>
  (side === "LEFT" ? line.oldLine : line.newLine) !== null;

function push<T>(map: Map<DiffLine, T[]>, line: DiffLine, value: T) {
  const list = map.get(line);
  if (list) list.push(value);
  else map.set(line, [value]);
}

/**
 * The files of a diff with what goes on their lines.
 * @param triage null when the diff is not the one it was validated against
 * @param decisions empty then, too
 * @param threads empty when the diff is not of the pull request's head
 * @param drafts the person's drafts that fit this diff; empty, too, when it is not the head's
 */
export function fileViews(
  diff: PrDiff,
  triage: Triage | null,
  decisions: readonly DecisionView[],
  threads: readonly ReviewThread[],
  drafts: readonly DraftComment[] = [],
): FileView[] {
  const triaged = new Map(triage?.files.map((file) => [file.path, file]));
  const omitted = new Set(diff.partial?.omittedPaths);
  const byFile = Map.groupBy(threads, (thread) => thread.path);
  const draftsByFile = Map.groupBy(drafts, (draft) => draft.path);
  return diff.files.map((file) => {
    const entry = triaged.get(file.path);
    const folder = file.path.slice(0, -baseName(file.path).length);
    return {
      file,
      folder,
      name: baseName(file.path),
      attention: entry?.attention ?? null,
      reason: entry?.reason ?? null,
      noLines: hasLines(file) ? null : noLinesReason(file, omitted.has(file.path)),
      ...lineNotes(
        file,
        entry,
        decisions,
        byFile.get(file.path) ?? [],
        draftsByFile.get(file.path) ?? [],
      ),
    };
  });
}

function lineNotes(
  file: DiffFile,
  entry: Triage["files"][number] | undefined,
  decisions: readonly DecisionView[],
  fileThreads: readonly ReviewThread[],
  fileDrafts: readonly DraftComment[],
): { notes: LineNotes; looseThreads: ReviewThread[] } {
  const marks = new Map<DiffLine, Mark[]>();
  const focus = new Map<DiffLine, FocusBand[]>();
  const focusStart = new Map<DiffLine, FocusBand[]>();
  const cards = new Map<DiffLine, DecisionView[]>();
  const threads = new Map<DiffLine, ReviewThread[]>();
  const drafts = new Map<DiffLine, DraftComment[]>();
  const looseThreads: ReviewThread[] = [];

  for (const { side, startLine, endLine, note } of entry?.focus ?? []) {
    const range = resolveRange(file, side, startLine, endLine);
    // The validator made sure that every range resolves.
    if (!range.ok) continue;
    const band = { side, note, linesText: rangeText(side, startLine, endLine) };
    for (const line of range.lines) push(focus, line, band);
    const first = range.lines[0];
    if (first) push(focusStart, first, band);
  }

  const order = new Map<DiffLine, number>();
  for (const hunk of file.hunks) for (const line of hunk.lines) order.set(line, order.size);
  const inOrder = (line: DiffLine) => order.get(line) ?? -1;
  for (const view of decisions) {
    let last: DiffLine | null = null;
    for (const anchor of view.anchors) {
      if (anchor.path !== file.path) continue;
      for (const line of anchor.lines) {
        if (isOnSide(line, anchor.side)) {
          const { number } = view;
          const known = marks.get(line)?.some((mark) => mark.number === number);
          if (!known) {
            push(marks, line, { number, title: view.decision.title, side: anchor.side });
          }
        }
        if (last === null || inOrder(line) > inOrder(last)) last = line;
      }
    }
    if (last) push(cards, last, view);
  }

  for (const thread of fileThreads) {
    const line = threadLine(file, thread);
    if (line) push(threads, line, thread);
    else looseThreads.push(thread);
  }
  for (const draft of fileDrafts) {
    const line = lastLineOf(file, draft.side, draft.line);
    if (line) push(drafts, line, draft);
  }
  return { notes: { marks, focus, focusStart, cards, threads, drafts }, looseThreads };
}

/** Threads of files that the diff does not have. */
export function threadsElsewhere(
  diff: PrDiff,
  threads: readonly ReviewThread[],
): readonly ReviewThread[] {
  const paths = new Set(diff.files.map((file) => file.path));
  return threads.filter((thread) => !paths.has(thread.path));
}

/** Where a decision's card is. */
export interface CardPlace {
  path: string;
  decisionId: string;
}

/** All decision cards, from the top of the diff to its end. */
export function cardOrder(views: readonly FileView[]): CardPlace[] {
  return views.flatMap(({ file, notes }) =>
    file.hunks.flatMap((hunk) =>
      hunk.lines.flatMap((line) =>
        (notes.cards.get(line) ?? []).map(({ decision }) => ({
          path: file.path,
          decisionId: decision.id,
        })),
      ),
    ),
  );
}

/** Whether a target in the address names this line. */
export function isTargetLine(line: DiffLine, target: FilesTarget | null): boolean {
  if (!target?.line) return false;
  return (target.line.side === "LEFT" ? line.oldLine : line.newLine) === target.line.number;
}

export function noLinesReason(file: DiffFile, omitted: boolean): string {
  if (omitted) return "GitHub does not send the lines of this file.";
  if (file.binary) return "Binary file. There are no lines to show.";
  const modes =
    file.oldMode !== null && file.newMode !== null && file.oldMode !== file.newMode
      ? ` Mode changed from ${file.oldMode} to ${file.newMode}.`
      : "";
  switch (file.status) {
    case "renamed":
      return `Renamed. There are no changed lines to show.${modes}`;
    case "copied":
      return `Copied. There are no changed lines to show.${modes}`;
    case "modified":
      return modes ? modes.trim() : "There are no changed lines to show.";
    default:
      return "Empty file.";
  }
}

// ---------------------------------------------------------------------------
// The split layout

/** A row of the split layout: the old file on the left, the new one on the right. */
export interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

/**
 * Pairs the lines for the split layout. In every run of changed lines the
 * first removed line is beside the first added one, and so on; an unchanged
 * line is on both sides.
 */
export function splitRows(lines: readonly DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let removed: DiffLine[] = [];
  let added: DiffLine[] = [];
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      rows.push({ left: removed[i] ?? null, right: added[i] ?? null });
    }
    removed = [];
    added = [];
  };
  for (const line of lines) {
    if (line.kind === "del") removed.push(line);
    else if (line.kind === "add") added.push(line);
    else {
      flush();
      rows.push({ left: line, right: line });
    }
  }
  flush();
  return rows;
}

// ---------------------------------------------------------------------------
// Which files and walkthrough slices start open

/** With more lines than this in the slices that would start open, they start closed. */
export const OPEN_LIMIT = 1500;

/** A file with more changed lines than this starts closed in file order. */
export const FILE_OPEN_LIMIT = 400;

/** Whether a file starts open in file order: not deleted, and not a large change. */
export function fileStartsOpen(file: DiffFile): boolean {
  return file.status !== "deleted" && file.additions + file.deletions <= FILE_OPEN_LIMIT;
}
