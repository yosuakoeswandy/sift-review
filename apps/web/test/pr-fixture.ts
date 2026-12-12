// A pull request page's data for tests, from the sample in fixtures/acme-shop-88.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  DecisionResponse,
  PrComment,
  PrDetail,
  PrTriage,
  ReviewThread,
  Triage,
  TriageRun,
  TriageState,
} from "@sift/api-types";
import { parseDiff } from "@sift/diff";

const read = (name: string) =>
  readFileSync(join(import.meta.dirname, "../../../fixtures/acme-shop-88", name), "utf8");

export const sampleTriage = (): Triage => JSON.parse(read("sift-triage.json")) as Triage;
export const HEAD = sampleTriage().pr.headSha;
export const NEWER = "7d1f0c93be24a86f5c0e9a1b3d7784ce52f6a0d8";
export const sampleFiles = () => parseDiff(read("pr.diff")).files;

export const user = (login: string) => ({ login, avatarUrl: null });

export function triageOf(triage: Triage = sampleTriage(), over: Partial<PrTriage> = {}): PrTriage {
  return {
    id: 7,
    triage,
    diff: { headSha: HEAD, files: sampleFiles(), partial: null },
    responses: [],
    viewedSteps: [],
    createdAt: "2026-11-24T15:54:36Z",
    provider: "claude",
    model: "m",
    effort: "medium",
    ...over,
  };
}

export function stateOf(over: Partial<TriageState> = {}): TriageState {
  return { summary: null, stale: false, activeRun: null, lastRun: null, ...over };
}

export const SUMMARY: NonNullable<TriageState["summary"]> = {
  headSha: HEAD,
  tier: "high",
  headline: "Headline",
  files: { mustRead: 2, worthALook: 6, skimOrSkip: 3 },
  decisions: 6,
  hasWalkthrough: true,
  createdAt: "2026-11-24T15:54:36Z",
};

export function runOf(over: Partial<TriageRun> = {}): TriageRun {
  return {
    id: 1,
    headSha: HEAD,
    status: "running",
    trigger: "opened",
    provider: "claude",
    model: null,
    effort: null,
    repairRounds: 0,
    queuedAt: "2026-11-24T15:53:00Z",
    startedAt: null,
    finishedAt: null,
    progress: null,
    error: null,
    failureKind: null,
    notes: [],
    costUsd: null,
    ...over,
  };
}

/** Triaged at its head unless told otherwise; the author is mira-k. */
export function prOf(over: Partial<PrDetail> = {}): PrDetail {
  return {
    repo: { owner: "acme", name: "shop" },
    number: 88,
    title: "Free shipping over $50",
    url: "https://github.com/acme/shop/pull/88",
    state: "open",
    isDraft: false,
    author: user("mira-k"),
    createdAt: "2026-11-24T15:52:00Z",
    updatedAt: "2026-11-24T15:52:00Z",
    body: "",
    head: { ref: "feature/free-shipping", sha: HEAD },
    base: { ref: "main", sha: "base" },
    labels: [],
    assignees: [],
    additions: 107,
    deletions: 7,
    changedFiles: 11,
    commits: [],
    checks: { total: 0, passed: 0, failed: 0, pending: 0, items: [] },
    reviews: { approvedBy: [], changesRequestedBy: [], requestedReviewers: [] },
    mergeable: "mergeable",
    comments: [],
    threads: [],
    drafts: [],
    viewedFiles: [],
    pendingReview: null,
    lastReviewedSha: null,
    triageState: stateOf({ summary: SUMMARY }),
    triage: triageOf(),
    liveDiff: null,
    liveDiffError: null,
    withheld: [],
    fetchedAt: "2026-11-24T15:52:00Z",
    ...over,
  };
}

/** Pushed to since it was triaged. */
export function stalePr(over: Partial<PrDetail> = {}): PrDetail {
  return prOf({
    head: { ref: "feature/free-shipping", sha: NEWER },
    triageState: stateOf({ summary: SUMMARY, stale: true }),
    liveDiff: { headSha: NEWER, files: sampleFiles(), partial: null },
    ...over,
  });
}

export function untriagedPr(over: Partial<PrDetail> = {}): PrDetail {
  return prOf({
    triageState: stateOf(),
    triage: null,
    liveDiff: { headSha: HEAD, files: sampleFiles(), partial: null },
    ...over,
  });
}

export function answer(over: Partial<DecisionResponse> = {}): DecisionResponse {
  return {
    decisionId: "d1",
    role: "reviewer",
    answer: "agree",
    headSha: HEAD,
    githubThreadId: null,
    userLogin: "dnovak",
    answeredAt: "2026-11-24T16:00:00Z",
    ...over,
  };
}

export function commentOf(login: string | null, createdAt: string, over: Partial<PrComment> = {}) {
  return {
    id: `C_${createdAt}`,
    review: null,
    author: login === null ? null : user(login),
    body: "Text",
    createdAt,
    url: "https://github.com/acme/shop/pull/88#c",
    ...over,
  } satisfies PrComment;
}

export function threadOf(comments: PrComment[], over: Partial<ReviewThread> = {}): ReviewThread {
  return {
    id: `T_${comments[0]?.id ?? "empty"}`,
    path: "src/orders/totals.ts",
    side: "RIGHT",
    line: 39,
    startLine: null,
    isResolved: false,
    isOutdated: false,
    comments,
    ...over,
  };
}
