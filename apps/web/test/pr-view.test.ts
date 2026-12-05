import type { CheckSummary } from "@sift/api-types";
import { parseDiff } from "@sift/diff";
import { describe, expect, it } from "vitest";
import {
  answeredCount,
  answerViews,
  type AnswerView,
  approvalsCell,
  attentionCounts,
  checksCell,
  commentsCell,
  conversation,
  decisionsCell,
  decisionViews,
  filesHash,
  mergeStatus,
  parseFilesHash,
  participants,
  rangeText,
  repoUrl,
  reviewerViews,
  shownDiff,
  triageNotices,
} from "../src/lib/pr-view";
import {
  answer,
  commentOf,
  HEAD,
  NEWER,
  prOf,
  runOf,
  sampleTriage,
  stalePr,
  stateOf,
  SUMMARY,
  threadOf,
  triageOf,
  untriagedPr,
  user,
} from "./pr-fixture";

describe("which diff is drawn", () => {
  it("is the triaged one, with everything, when the triage is of the head", () => {
    const pr = prOf();
    const shown = shownDiff(pr);
    expect(shown.diff).toBe(pr.triage?.diff);
    expect(shown).toMatchObject({ threads: true, notice: null, walkthroughUnavailable: null });
    expect(shown.triage).toBe(pr.triage?.triage);
    // Asking for the triaged one changes nothing.
    expect(shownDiff(pr, "triaged")).toEqual(shown);
  });

  it("is the current one, without annotations, when the triage is stale", () => {
    const pr = stalePr();
    const shown = shownDiff(pr);
    expect(shown.diff).toBe(pr.liveDiff);
    expect(shown.triage).toBeNull();
    expect(shown.threads).toBe(true);
    expect(shown.notice).toEqual({ kind: "stale", triagedSha: HEAD, headSha: NEWER });
    expect(shown.walkthroughUnavailable).toMatch(/older commit/);
  });

  it("is the triaged one when a person asks for it, marked as not current", () => {
    const pr = stalePr();
    const shown = shownDiff(pr, "triaged");
    expect(shown.diff).toBe(pr.triage?.diff);
    expect(shown.triage).toBe(pr.triage?.triage);
    expect(shown.threads).toBe(false);
    expect(shown.notice).toEqual({ kind: "not-current", triagedSha: HEAD, headSha: NEWER });
    expect(shown.walkthroughUnavailable).toBeNull();
  });

  it("is never the triaged one by default, even when the current one is missing", () => {
    const pr = stalePr({ liveDiff: null, liveDiffError: "GitHub is down." });
    expect(shownDiff(pr)).toMatchObject({ diff: null, triage: null, threads: false });
    expect(shownDiff(pr).notice?.kind).toBe("stale");
  });

  it("is never a diff of another commit than the head", () => {
    const pr = untriagedPr();
    if (pr.liveDiff) pr.liveDiff.headSha = NEWER;
    expect(shownDiff(pr)).toMatchObject({ diff: null, threads: false });
  });

  it("is the current one, without a walkthrough, when there is no triage", () => {
    const pr = untriagedPr();
    expect(shownDiff(pr)).toEqual({
      diff: pr.liveDiff,
      triage: null,
      threads: true,
      notice: null,
      walkthroughUnavailable: "This pull request has not been triaged.",
    });
    expect(shownDiff(pr, "triaged").diff).toBe(pr.liveDiff);
    const running = untriagedPr({ triageState: stateOf({ activeRun: runOf() }) });
    expect(shownDiff(running).walkthroughUnavailable).toMatch(/still analyzing/);
  });

  it("says why there is none", () => {
    const pr = untriagedPr({ liveDiff: null, liveDiffError: "GitHub is down." });
    expect(shownDiff(pr).notice).toEqual({ kind: "unavailable", message: "GitHub is down." });
  });

  it("says when the agent wrote no walkthrough", () => {
    const { walkthrough: _walkthrough, ...triage } = sampleTriage();
    expect(shownDiff(prOf({ triage: triageOf(triage) })).walkthroughUnavailable).toMatch(
      /wrote no walkthrough/,
    );
  });
});

describe("where triage stands", () => {
  const failed = runOf({ status: "failed", error: "Stopped." });
  it.each([
    ["never triaged", stateOf(), []],
    ["triaged", stateOf({ summary: SUMMARY, lastRun: runOf({ status: "succeeded" }) }), []],
    ["analyzing", stateOf({ activeRun: runOf() }), [{ kind: "analyzing", waiting: false }]],
    [
      "waiting",
      stateOf({ activeRun: runOf({ status: "queued" }) }),
      [{ kind: "analyzing", waiting: true }],
    ],
    [
      "provisional",
      stateOf({ summary: SUMMARY, activeRun: runOf() }),
      [{ kind: "re-analyzing", triagedSha: HEAD, waiting: false }],
    ],
    ["failed", stateOf({ lastRun: failed }), [{ kind: "failed", message: "Stopped." }]],
    // A new run answers the failed one.
    [
      "trying again",
      stateOf({ lastRun: failed, activeRun: runOf() }),
      [{ kind: "analyzing", waiting: false }],
    ],
    [
      "cancelled",
      stateOf({ lastRun: runOf({ status: "failed", failureKind: "cancelled", error: "No." }) }),
      [{ kind: "cancelled" }],
    ],
    [
      "stale",
      stateOf({ summary: SUMMARY, stale: true }),
      [{ kind: "stale", triagedSha: HEAD, headSha: NEWER }],
    ],
    [
      "stale, and the run for the head failed",
      stateOf({ summary: SUMMARY, stale: true, lastRun: failed }),
      [
        { kind: "failed", message: "Stopped." },
        { kind: "stale", triagedSha: HEAD, headSha: NEWER },
      ],
    ],
  ])("%s", (_name, state, expected) => {
    expect(triageNotices(state, NEWER)).toEqual(expected);
  });
});

it("counts the files per attention level", () => {
  expect(attentionCounts(sampleTriage())).toEqual({
    "must-read": 2,
    "worth-a-look": 6,
    "skim-or-skip": 3,
  });
});

describe("decisions", () => {
  it("come in the triage's order, with their anchors resolved", () => {
    const views = decisionViews(prOf().triage);
    expect(views.map((v) => [v.number, v.total, v.decision.id])).toEqual(
      [1, 2, 3, 4, 5, 6].map((n) => [n, 6, `d${n}`]),
    );
    const anchors = views.flatMap((v) =>
      v.anchors.map((a) => [
        `${a.name} ${a.linesText}`,
        a.lines.map((l) => `${l.kind} ${l.oldLine ?? ""}:${l.newLine ?? ""}`),
      ]),
    );
    expect(anchors).toEqual([
      // The removed line travels with the new line after it.
      ["totals.ts line 55", ["del 37:", "add :55"]],
      ["renderInvoice.ts line 7", ["context 7:7"]],
      ["totals.ts line 57", ["context 38:57"]],
      ["flags.ts line 14", ["add :14"]],
      ["totals.ts line 19", ["add :19"]],
      ["fr.json line 7", ["add :7"]],
      ["ShippingRow.tsx line 17", ["add :17"]],
      ["renderInvoice.ts line 9", ["add :9"]],
    ]);
  });

  it("resolve an anchor on removed lines on the old side", () => {
    const triage = sampleTriage();
    const [first] = triage.decisions;
    if (!first) throw new Error("no decision");
    first.anchors = [{ path: "gone.ts", side: "LEFT", startLine: 1, endLine: 2 }];
    const { files } = parseDiff(
      "diff --git a/gone.ts b/gone.ts\ndeleted file mode 100644\n--- a/gone.ts\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-one\n-two\n",
    );
    const pr = prOf({
      triage: triageOf(triage, { diff: { headSha: HEAD, files, partial: null } }),
    });
    const [view] = decisionViews(pr.triage);
    expect(view?.anchors[0]).toMatchObject({ linesText: "old lines 1–2", side: "LEFT" });
    expect(view?.anchors[0]?.lines.map((l) => l.text)).toEqual(["one", "two"]);
  });

  it("take their lines from the triaged diff, also when it is stale", () => {
    const pr = stalePr();
    if (pr.liveDiff) pr.liveDiff.files = [];
    expect(decisionViews(pr.triage)[0]?.anchors[0]?.lines).toHaveLength(2);
  });

  it("are none without a triage", () => {
    expect(decisionViews(untriagedPr().triage)).toEqual([]);
  });

  const states = (viewer: string | null, responses = [answer()]) =>
    answerViews(prOf({ triage: triageOf(undefined, { responses }) }), viewer);
  const each = (answers: ReadonlyMap<string, AnswerView>) => [...answers.values()];

  it("for a reviewer: the source decides the author line, and they can respond", () => {
    const views = states("dnovak");
    expect(each(views).map((v) => v.author.kind)).toEqual([
      "stated",
      "not-stated",
      "not-stated",
      "stated",
      "not-stated",
      "stated",
    ]);
    expect(each(views).map((v) => v.reviewer?.response?.answer)).toEqual(["agree", ...Array(5)]);
    expect(answeredCount(views)).toBe(1);
  });

  it("for the author: no reviewer line, and what the description lacks is theirs to confirm", () => {
    const confirmed = answer({ decisionId: "d2", role: "author", answer: "confirmed-intended" });
    const views = states("Mira-K", [confirmed]);
    expect(each(views).map((v) => v.author.kind)).toEqual([
      "stated",
      "confirmed",
      "unconfirmed",
      "stated",
      "unconfirmed",
      "stated",
    ]);
    expect(each(views).every((v) => v.reviewer === null)).toBe(true);
    // As the inbox counts: three stated and one confirmed.
    expect(answeredCount(views)).toBe(4);
  });

  it("offer nothing while it is not known who looks", () => {
    expect(
      each(states(null)).every((v) => v.reviewer === null && v.author.kind !== "unconfirmed"),
    ).toBe(true);
  });

  it("have one part of the bar each", () => {
    const answers = states("dnovak", [answer(), answer({ decisionId: "d3", answer: "discuss" })]);
    expect(decisionsCell(decisionViews(prOf().triage), answers)).toEqual({
      meta: "2 of 6 answered",
      bar: ["ok", "muted", "warn", "muted", "muted", "muted"].map((tone) => ({ tone, count: 1 })),
    });
  });
});

describe("places in Files changed", () => {
  it.each([
    { path: "src/a.ts", line: null },
    { path: "src/a.ts", line: { side: "RIGHT", number: 7 } },
    { path: "a b/c#d:e.ts", line: { side: "LEFT", number: 120 } },
  ] as const)("%j", (target) => {
    expect(parseFilesHash(filesHash(target))).toEqual(target);
  });

  it("are not just any fragment", () => {
    for (const hash of ["", "files", "R:src/a.ts", "Rx:src/a.ts", "file:", "R7:"]) {
      expect(parseFilesHash(hash)).toBeNull();
    }
  });

  it("are named by their lines", () => {
    expect(rangeText("RIGHT", 55, 55)).toBe("line 55");
    expect(rangeText("RIGHT", 18, 19)).toBe("lines 18–19");
    expect(rangeText("LEFT", 3, 3)).toBe("old line 3");
  });
});

describe("the merge summary", () => {
  const checks = (passed: number, failed = 0, pending = 0, skipped = 0): CheckSummary => ({
    total: passed + failed + pending,
    passed,
    failed,
    pending,
    items: Array.from({ length: passed + failed + pending + skipped }, (_, i) => ({
      name: `c${i}`,
      status: i < skipped ? ("skipped" as const) : ("passed" as const),
      url: null,
      durationSeconds: null,
    })),
  });

  it.each([
    ["passed", { checks: checks(2) }, "ok", "Checks passed, no conflicts"],
    ["no checks", {}, "ok", "No conflicts"],
    ["only skipped checks", { checks: checks(0, 0, 0, 1) }, "ok", "No conflicts"],
    ["failed", { checks: checks(2, 1) }, "bad", "Checks failed"],
    ["running", { checks: checks(2, 0, 1) }, "warn", "Checks are running"],
    ["failed and running", { checks: checks(0, 1, 1) }, "bad", "Checks failed"],
    ["conflicts", { checks: checks(2), mergeable: "conflicting" }, "bad", "Merge conflicts"],
    ["unknown", { mergeable: "unknown" }, "muted", "Looking for merge conflicts"],
    ["draft", { isDraft: true, mergeable: "conflicting" }, "muted", "Draft"],
    ["merged", { state: "merged", mergeable: "unknown" }, "info", "Merged"],
    ["closed", { state: "closed", checks: checks(2, 1) }, "bad", "Closed"],
  ] as const)("%s", (_name, over, tone, title) => {
    expect(mergeStatus(prOf(over))).toMatchObject({ tone, title });
  });

  it("does not hide conflicts behind a draft", () => {
    expect(mergeStatus(prOf({ isDraft: true, mergeable: "conflicting" })).detail).toContain(
      "There are conflicts with main.",
    );
  });

  it("sums up checks", () => {
    expect(checksCell(prOf({ checks: checks(3, 1, 2, 1) }))).toEqual({
      meta: "1 failed, 2 running, 3 passed, 1 skipped",
      bar: [
        { tone: "bad", count: 1 },
        { tone: "warn", count: 2 },
        { tone: "ok", count: 3 },
        { tone: "muted", count: 1 },
      ],
    });
    expect(checksCell(prOf())).toEqual({ meta: "None", bar: [] });
  });

  it("sums up comments and threads", () => {
    const comment = commentOf("lena-b", "2026-11-24T10:00:00Z");
    const threads = [threadOf([comment]), threadOf([comment], { isResolved: true })];
    expect(commentsCell(prOf({ comments: [comment], threads }))).toEqual({
      meta: "3 comments, 1 unresolved",
      bar: [
        { tone: "warn", count: 1 },
        { tone: "ok", count: 1 },
      ],
    });
    expect(commentsCell(prOf()).meta).toBe("None");
  });

  it("sums up approvals, and lists each person once", () => {
    const pr = prOf({
      reviews: {
        approvedBy: [user("lena-b")],
        changesRequestedBy: [user("dnovak")],
        // Asked again.
        requestedReviewers: [user("DNovak"), user("acme/web")],
      },
    });
    expect(approvalsCell(pr).meta).toBe("1 requested changes, 1 approved, 2 waiting");
    expect(reviewerViews(pr).map((r) => [r.user.login, r.statuses])).toEqual([
      ["dnovak", ["changes-requested", "requested"]],
      ["lena-b", ["approved"]],
      ["acme/web", ["requested"]],
    ]);
    expect(approvalsCell(prOf()).meta).toBe("No reviews");
  });
});

describe("the conversation", () => {
  const first = commentOf("lena-b", "2026-11-24T10:00:00Z");
  const second = commentOf("lena-b", "2026-11-24T11:00:00Z");
  const third = commentOf("dnovak", "2026-11-24T12:00:00Z");
  const pr = prOf({
    comments: [third, first],
    threads: [
      threadOf([second, commentOf("dnovak", "2026-11-24T13:00:00Z")]),
      threadOf([commentOf(null, "2026-11-24T09:00:00Z")], { isResolved: true }),
    ],
  });
  const dates = (...args: Parameters<typeof conversation>) =>
    conversation(...args).map((item) => item.createdAt.slice(11, 13));

  it("is in order of time, threads by their first comment", () => {
    expect(dates(pr, "all", "dnovak")).toEqual(["09", "10", "11", "12"]);
  });

  it("can show unresolved threads, or what the person took part in", () => {
    expect(dates(pr, "unresolved", "dnovak")).toEqual(["11"]);
    expect(dates(pr, "yours", "DNovak")).toEqual(["11", "12"]);
    expect(dates(pr, "yours", null)).toEqual([]);
  });

  it("has its participants listed once, the author first", () => {
    expect(participants(pr).map((u) => u.login)).toEqual(["mira-k", "dnovak", "lena-b"]);
  });
});

it("lists a bot once, though GitHub gives it two names", () => {
  const pr = prOf({
    author: user("dependabot"),
    comments: [commentOf("dependabot[bot]", "2026-11-24T10:00:00Z")],
  });
  expect(participants(pr).map((u) => u.login)).toEqual(["dependabot"]);
});

it("knows the repository's address", () => {
  expect(repoUrl(prOf())).toBe("https://github.com/acme/shop");
});
