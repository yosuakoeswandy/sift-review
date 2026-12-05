// What the pull request page shows, worked out from the server's data. No
// React in here; every line range goes through @sift/diff.

import type {
  Attention,
  CheckItem,
  Decision,
  DecisionResponse,
  DiffFile,
  DiffLine,
  DiffSide,
  PrComment,
  PrDetail,
  PrDiff,
  PrTriage,
  ReviewThread,
  Triage,
  TriageState,
  UserRef,
} from "@sift/api-types";
import { resolveRange } from "@sift/diff";
import { plural } from "@/lib/format";

const same = (a: string | undefined, b: string | null) =>
  a !== undefined && b !== null && a.toLowerCase() === b.toLowerCase();

// ---------------------------------------------------------------------------
// Which diff is drawn

/** "triaged" is what the person asks for when they follow the link in the stale notice. */
export type DiffChoice = "current" | "triaged";

export type DiffNotice =
  /** The current diff is shown without annotations; the triaged one is on offer. */
  | { kind: "stale"; triagedSha: string; headSha: string }
  /** The triaged diff is shown with annotations; it is not the current code. */
  | { kind: "not-current"; triagedSha: string; headSha: string }
  /** There is no diff to show. */
  | { kind: "unavailable"; message: string };

export interface ShownDiff {
  /** The diff to draw; null when it could not be read. */
  diff: PrDiff | null;
  /** The triage to annotate it with. Set only when `diff` is the diff it was validated against. */
  triage: Triage | null;
  /** Review threads have line numbers of the current head, so they are drawn only on its diff. */
  threads: boolean;
  notice: DiffNotice | null;
  /** Null when the walkthrough can be shown; otherwise why not. */
  walkthroughUnavailable: string | null;
}

export function shownDiff(pr: PrDetail, choice: DiffChoice = "current"): ShownDiff {
  const { triage, triageState, liveDiff, liveDiffError, head } = pr;

  if (triage && triage.diff.headSha === head.sha) {
    return annotated(triage.triage, triage.diff, true, null);
  }
  const commits = triage && { triagedSha: triage.diff.headSha, headSha: head.sha };
  if (triage && commits && choice === "triaged") {
    return annotated(triage.triage, triage.diff, false, { kind: "not-current", ...commits });
  }
  // A diff of another commit is not the current one, whatever it is called.
  const diff = liveDiff?.headSha === head.sha ? liveDiff : null;
  return {
    diff,
    triage: null,
    threads: diff !== null,
    notice: commits
      ? { kind: "stale", ...commits }
      : diff
        ? null
        : { kind: "unavailable", message: liveDiffError ?? "The diff is not available." },
    walkthroughUnavailable: commits
      ? "The walkthrough is of an older commit."
      : triageState.activeRun
        ? "Sift is still analyzing this pull request."
        : "This pull request has not been triaged.",
  };
}

function annotated(
  triage: Triage,
  diff: PrDiff,
  threads: boolean,
  notice: DiffNotice | null,
): ShownDiff {
  return {
    diff,
    triage,
    threads,
    notice,
    walkthroughUnavailable: triage.walkthrough
      ? null
      : "The agent wrote no walkthrough for this pull request.",
  };
}

// ---------------------------------------------------------------------------
// Where triage stands

export type TriageNotice =
  /** `waiting` while the run waits for others to finish. */
  | { kind: "analyzing"; waiting: boolean }
  /** The tier on show may change. */
  | { kind: "re-analyzing"; triagedSha: string; waiting: boolean }
  | { kind: "stale"; triagedSha: string; headSha: string }
  | { kind: "failed"; message: string }
  | { kind: "cancelled" };

/** What to say about the state of triage, following the comment on `TriageState`. */
export function triageNotices(state: TriageState, headSha: string): TriageNotice[] {
  const { summary, stale, activeRun, lastRun } = state;
  const notices: TriageNotice[] = [];
  if (activeRun) {
    const waiting = activeRun.status === "queued";
    notices.push(
      summary
        ? { kind: "re-analyzing", triagedSha: summary.headSha, waiting }
        : { kind: "analyzing", waiting },
    );
  } else if (lastRun?.status === "failed" && lastRun.failureKind === "cancelled") {
    notices.push({ kind: "cancelled" });
  } else if (lastRun?.status === "failed") {
    notices.push({ kind: "failed", message: lastRun.error ?? "The run ended without a reason." });
  }
  if (summary && stale) notices.push({ kind: "stale", triagedSha: summary.headSha, headSha });
  return notices;
}

/** How many files the triage put at each attention level. */
export function attentionCounts(triage: Triage): Record<Attention, number> {
  const counts: Record<Attention, number> = {
    "must-read": 0,
    "worth-a-look": 0,
    "skim-or-skip": 0,
  };
  for (const file of triage.files) counts[file.attention]++;
  return counts;
}

// ---------------------------------------------------------------------------
// Decisions

export interface AnchorView {
  path: string;
  /** The last part of the path. */
  name: string;
  side: DiffSide;
  startLine: number;
  endLine: number;
  /** "line 55" or "lines 18–19"; says so when the lines are of the old file. */
  linesText: string;
  /** The anchored lines, from the diff the triage was validated against. */
  lines: DiffLine[];
}

export type AuthorState =
  /** "Stated in the description". */
  | { kind: "stated" }
  /** "Not stated in the description": found in the code, and the person is not the author. */
  | { kind: "not-stated" }
  /** The person is the author and has not answered. */
  | { kind: "unconfirmed" }
  | { kind: "confirmed"; response: DecisionResponse };

/**
 * A decision as the triage has it. Answers are apart, in `AnswerView`, so that
 * answering one does not make the files and slices that hold its card anew.
 */
export interface DecisionView {
  decision: Decision;
  /** Counted from 1, in the order the triage gives. */
  number: number;
  total: number;
  anchors: AnchorView[];
}

/** Where a decision stands with the person running Sift. */
export interface AnswerView {
  author: AuthorState;
  /** Null when the person is the author, who does not review. */
  reviewer: { response: DecisionResponse | null } | null;
  /** Whether the person has dealt with it, counted as the inbox counts. */
  answered: boolean;
}

export function rangeText(side: DiffSide, startLine: number, endLine: number): string {
  const lines = startLine === endLine ? `line ${startLine}` : `lines ${startLine}–${endLine}`;
  return side === "LEFT" ? `old ${lines}` : lines;
}

export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** The decisions of the triage, in its order. */
export function decisionViews(prTriage: Pick<PrTriage, "triage" | "diff"> | null): DecisionView[] {
  if (!prTriage) return [];
  const { triage, diff } = prTriage;
  const files = new Map(diff.files.map((file) => [file.path, file]));
  return triage.decisions.map((decision, index) => ({
    decision,
    number: index + 1,
    total: triage.decisions.length,
    anchors: decision.anchors.map((anchor) => anchorView(anchor, files.get(anchor.path))),
  }));
}

/** Whether the person running Sift is the author of the pull request. */
export const isAuthor = (pr: Pick<PrDetail, "author">, viewer: string | null) =>
  same(pr.author.login, viewer);

/**
 * Where each decision of the triage stands with the person, by decision id.
 * @param viewer the login of the person running Sift; null while it is not known
 * @param responses their answers; the triage's own when not given
 */
export function answerViews(
  pr: Pick<PrDetail, "triage" | "author">,
  viewer: string | null,
  responses: readonly DecisionResponse[] = pr.triage?.responses ?? [],
): ReadonlyMap<string, AnswerView> {
  const out = new Map<string, AnswerView>();
  if (!pr.triage) return out;
  const author = isAuthor(pr, viewer);
  for (const decision of pr.triage.triage.decisions) {
    const mine = responses.filter((response) => response.decisionId === decision.id);
    const asAuthor = mine.find((response) => response.role === "author");
    const asReviewer = mine.find((response) => response.role === "reviewer") ?? null;
    const stated = decision.source === "description";
    out.set(decision.id, {
      author: stated
        ? { kind: "stated" }
        : !author
          ? { kind: "not-stated" }
          : asAuthor
            ? { kind: "confirmed", response: asAuthor }
            : { kind: "unconfirmed" },
      reviewer: author || viewer === null ? null : { response: asReviewer },
      answered: mine.length > 0 || (author && stated),
    });
  }
  return out;
}

function anchorView(anchor: Decision["anchors"][number], file: DiffFile | undefined): AnchorView {
  const { path, side, startLine, endLine } = anchor;
  const range = file && resolveRange(file, side, startLine, endLine);
  return {
    path,
    name: baseName(path),
    side,
    startLine,
    endLine,
    linesText: rangeText(side, startLine, endLine),
    // The validator made sure that every anchor resolves.
    lines: range?.ok ? range.lines : [],
  };
}

export const answeredCount = (answers: ReadonlyMap<string, AnswerView>) =>
  [...answers.values()].filter((answer) => answer.answered).length;

// ---------------------------------------------------------------------------
// Places in Files changed

/** A file, or a line of a file. */
export interface FilesTarget {
  path: string;
  line: { side: DiffSide; number: number } | null;
}

/** The fragment of an address that names a place in Files changed. */
export function filesHash({ path, line }: FilesTarget): string {
  return line ? `${line.side === "LEFT" ? "L" : "R"}${line.number}:${path}` : `file:${path}`;
}

export function parseFilesHash(hash: string): FilesTarget | null {
  const file = /^file:(.+)$/s.exec(hash);
  if (file?.[1]) return { path: file[1], line: null };
  const line = /^([LR])(\d{1,9}):(.+)$/s.exec(hash);
  if (!line?.[1] || !line[2] || !line[3]) return null;
  return {
    path: line[3],
    line: { side: line[1] === "L" ? "LEFT" : "RIGHT", number: Number(line[2]) },
  };
}

/** The fragment of an address that names a step, or a supporting group, of the walkthrough. */
export const stepHash = (id: string) => `step:${id}`;

export const parseStepHash = (hash: string) => /^step:(.+)$/s.exec(hash)?.[1] ?? null;

// ---------------------------------------------------------------------------
// Merge summary

export type Tone = "ok" | "warn" | "bad" | "muted" | "info";

export interface MergeStatus {
  tone: Tone;
  title: string;
  detail: string;
}

/**
 * Where the pull request stands, in what GitHub reports. Says nothing about
 * whether it may be merged: branch rules are not in the data.
 */
export function mergeStatus(pr: PrDetail): MergeStatus {
  const { checks, mergeable, base } = pr;
  const checksText =
    checks.items.length === 0
      ? "This commit has no checks."
      : checks.failed > 0
        ? `${checks.failed} of ${plural(checks.total, "check")} failed.`
        : checks.pending > 0
          ? `${checks.pending} of ${plural(checks.total, "check")} still running.`
          : checks.total === 0
            ? "All checks were skipped."
            : `${plural(checks.total, "check")} passed.`;
  const conflictText = {
    mergeable: `There are no conflicts with ${base.ref}.`,
    conflicting: `There are conflicts with ${base.ref}.`,
    unknown: "GitHub is still looking for merge conflicts.",
  }[mergeable];
  const both = `${checksText} ${conflictText}`;

  if (pr.state === "merged") {
    return { tone: "info", title: "Merged", detail: `This pull request is part of ${base.ref}.` };
  }
  if (pr.state === "closed") {
    return { tone: "bad", title: "Closed", detail: "This pull request was closed, not merged." };
  }
  if (pr.isDraft) return { tone: "muted", title: "Draft", detail: both };
  if (mergeable === "conflicting") {
    return { tone: "bad", title: "Merge conflicts", detail: both };
  }
  if (checks.failed > 0) return { tone: "bad", title: "Checks failed", detail: both };
  if (checks.pending > 0) return { tone: "warn", title: "Checks are running", detail: both };
  if (mergeable === "unknown") {
    return { tone: "muted", title: "Looking for merge conflicts", detail: both };
  }
  return {
    tone: "ok",
    title: checks.total > 0 ? "Checks passed, no conflicts" : "No conflicts",
    detail: both,
  };
}

/** A part of a bar, as wide as its count. */
export interface BarPart {
  tone: Tone;
  count: number;
}

export interface Cell {
  meta: string;
  bar: BarPart[];
}

const parts = (bar: BarPart[]) => bar.filter((part) => part.count > 0);
const listed = (texts: (string | false)[]) => texts.filter(Boolean).join(", ");

export function checksCell({ checks }: PrDetail): Cell {
  const others = checks.items.filter(isOther).length;
  return {
    meta:
      listed([
        checks.failed > 0 && `${checks.failed} failed`,
        checks.pending > 0 && `${checks.pending} running`,
        checks.passed > 0 && `${checks.passed} passed`,
        others > 0 && `${others} skipped`,
      ]) || "None",
    bar: parts([
      { tone: "bad", count: checks.failed },
      { tone: "warn", count: checks.pending },
      { tone: "ok", count: checks.passed },
      { tone: "muted", count: others },
    ]),
  };
}

const isOther = (item: CheckItem) => item.status === "skipped" || item.status === "neutral";

export function commentsCell(pr: PrDetail): Cell {
  const open = pr.threads.filter((thread) => !thread.isResolved).length;
  const total = pr.comments.length + pr.threads.length;
  return {
    meta:
      total === 0 ? "None" : listed([plural(total, "comment"), open > 0 && `${open} unresolved`]),
    bar: parts([
      { tone: "warn", count: open },
      { tone: "ok", count: pr.threads.length - open },
    ]),
  };
}

export type ReviewStatus = "approved" | "changes-requested" | "requested";

export interface ReviewerView {
  user: UserRef;
  /** Usually one; two when a review is requested again. */
  statuses: ReviewStatus[];
}

export function reviewerViews({ reviews }: PrDetail): ReviewerView[] {
  const byLogin = new Map<string, ReviewerView>();
  const add = (users: UserRef[], status: ReviewStatus) => {
    for (const user of users) {
      const key = user.login.toLowerCase();
      const known = byLogin.get(key);
      if (known) known.statuses.push(status);
      else byLogin.set(key, { user, statuses: [status] });
    }
  };
  add(reviews.changesRequestedBy, "changes-requested");
  add(reviews.approvedBy, "approved");
  add(reviews.requestedReviewers, "requested");
  return [...byLogin.values()];
}

export function approvalsCell({ reviews }: PrDetail): Cell {
  const changes = reviews.changesRequestedBy.length;
  const approved = reviews.approvedBy.length;
  const waiting = reviews.requestedReviewers.length;
  return {
    meta:
      listed([
        changes > 0 && `${changes} requested changes`,
        approved > 0 && `${approved} approved`,
        waiting > 0 && `${waiting} waiting`,
      ]) || "No reviews",
    bar: parts([
      { tone: "bad", count: changes },
      { tone: "ok", count: approved },
      { tone: "muted", count: waiting },
    ]),
  };
}

export function decisionsCell(
  views: readonly DecisionView[],
  answers: ReadonlyMap<string, AnswerView>,
): Cell {
  return {
    meta: `${answeredCount(answers)} of ${views.length} answered`,
    bar: views.map((view) => {
      const answer = answers.get(view.decision.id);
      return {
        tone: !answer?.answered
          ? "muted"
          : answer.reviewer?.response?.answer === "discuss"
            ? "warn"
            : "ok",
        count: 1,
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Conversation

export type ConversationItem =
  | { kind: "comment"; id: string; createdAt: string; comment: PrComment }
  | { kind: "thread"; id: string; createdAt: string; thread: ReviewThread };

export const COMMENT_FILTERS = ["all", "unresolved", "yours"] as const;
export type CommentFilter = (typeof COMMENT_FILTERS)[number];

/** Comments, review texts and review threads, oldest first. A thread counts from its first comment. */
export function conversation(
  pr: Pick<PrDetail, "comments" | "threads">,
  filter: CommentFilter,
  viewer: string | null,
): ConversationItem[] {
  const items: ConversationItem[] = [
    ...pr.comments.map((comment): ConversationItem => ({
      kind: "comment",
      id: comment.id,
      createdAt: comment.createdAt,
      comment,
    })),
    ...pr.threads.map((thread): ConversationItem => ({
      kind: "thread",
      id: thread.id,
      createdAt: thread.comments[0]?.createdAt ?? "",
      thread,
    })),
  ];
  const isMine = (comment: PrComment) => same(comment.author?.login, viewer);
  return items
    .filter((item) => {
      if (filter === "all") return true;
      if (filter === "unresolved") return item.kind === "thread" && !item.thread.isResolved;
      return item.kind === "comment" ? isMine(item.comment) : item.thread.comments.some(isMine);
    })
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

/** "totals.ts · line 39", for the thread's place. */
export function threadPlace({
  line,
  startLine,
  side,
}: Pick<ReviewThread, "line" | "startLine" | "side">): string | null {
  if (line === null) return null;
  // A thread that starts on the other side has a first line that may be after its last.
  return rangeText(side, startLine !== null && startLine < line ? startLine : line, line);
}

/** Everybody who took part, the author first. */
export function participants(pr: PrDetail): UserRef[] {
  const people = [
    pr.author,
    ...pr.commits.map((commit) => commit.author),
    ...pr.comments.map((comment) => comment.author),
    ...pr.threads.flatMap((thread) => thread.comments.map((comment) => comment.author)),
    ...pr.reviews.approvedBy,
    ...pr.reviews.changesRequestedBy,
  ];
  const byLogin = new Map<string, UserRef>();
  for (const person of people) {
    // GitHub names a bot with and without the suffix.
    const key = person?.login.toLowerCase().replace(/\[bot\]$/, "");
    if (person && key && !byLogin.has(key)) byLogin.set(key, person);
  }
  return [...byLogin.values()];
}

/** The repository on GitHub. */
export const repoUrl = (pr: Pick<PrDetail, "url">) => pr.url.replace(/\/pull\/\d+$/, "");
