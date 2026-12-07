// Comments, replies, resolving, Discuss and submitting a review, against the
// stand-in for GitHub.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ApiError,
  DraftCommentInput,
  DraftsResponse,
  PrDetail,
  ReviewInput,
  ThreadInput,
  Triage,
} from "@sift/api-types";
import { GitHubError } from "@sift/github";
import type { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.ts";
import { openStore, type Store } from "../src/db/open.ts";
import * as schema from "../src/db/schema.ts";
import { Inbox } from "../src/inbox.ts";
import { dataPaths } from "../src/paths.ts";
import { PullRequestDetails } from "../src/pull-request-detail.ts";
import { saveSnapshot } from "../src/pull-request-store.ts";
import { SAMPLE_PULL_REQUESTS, sampleDiff } from "../src/sample-github.ts";
import { createApp } from "../src/server.ts";
import { personFrom } from "../src/people.ts";
import { ingest } from "../src/triage/ingest.ts";
import { TriageQueue } from "../src/triage/queue.ts";
import { fakeAccess, snapshot, user, type FakeSetup } from "./fake-github.ts";

const FIXTURE = fileURLToPath(new URL("../../../fixtures/acme-shop-88/", import.meta.url));
const fixture = (name: string) => readFileSync(join(FIXTURE, name), "utf8");
const TRIAGE = JSON.parse(fixture("sift-triage.json")) as Triage;
const HEAD = TRIAGE.pr.headSha;
const DIFF = fixture("pr.diff");
/** A push after HEAD: one line added above line 7 of renderInvoice.ts. */
const NEWER = SAMPLE_PULL_REQUESTS.find((pr) => pr.state === "stale")?.headSha ?? "";
const PULL = "/repos/acme/shop/pulls/88";

let dir: string;
let store: Store;
let fake: FakeSetup;
let app: Hono;
let inbox: Inbox;
let prId: number;
let triageId: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sift-test-"));
  store = openStore(join(dir, "sift.db"));
  fake = fakeAccess();
  inbox = new Inbox(store, fake.access, fake.now);
  app = createApp({
    version: "0.0.0",
    store,
    webDir: dir,
    person: personFrom(
      store,
      fake.access,
      inbox,
      new PullRequestDetails(store, fake.access, fake.now),
    ),
    triage: new TriageQueue({
      store,
      paths: dataPaths(dir),
      config: defaultConfig(),
      access: fake.access,
      disabled: "Not in these tests.",
    }),
  });
  // mira-k opened it; the person running Sift is dnovak.
  const pr = snapshot(88, { headSha: HEAD });
  fake.github.pulls = [pr];
  fake.github.diffText = DIFF;
  prId = saveSnapshot(store.db, pr, new Date(fake.now())).id;
  const run = store.db
    .insert(schema.triageRuns)
    .values({ pullRequestId: prId, headSha: HEAD, requestedBy: "dnovak", provider: "claude" })
    .returning()
    .get();
  triageId = ingest(store.db, {
    runId: run.id,
    pullRequestId: prId,
    headSha: HEAD,
    baseSha: "base1",
    diffText: DIFF,
    triage: TRIAGE,
    run: {},
    finishedAt: new Date(),
  }).triageId;
});

afterEach(() => {
  inbox.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function request(method: string, path: string, body?: unknown, headers = {}): Promise<Response> {
  return Promise.resolve(
    app.request(`/api${path}`, {
      method,
      headers: {
        host: "localhost:7438",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
  );
}

async function ok<T>(response: Promise<Response>): Promise<T> {
  const answer = await response;
  expect(answer.status, await answer.clone().text()).toBe(200);
  return (await answer.json()) as T;
}

async function refused(response: Promise<Response>, status: number): Promise<ApiError> {
  const answer = await response;
  expect(answer.status, await answer.clone().text()).toBe(status);
  return (await answer.json()) as ApiError;
}

const page = () => ok<PrDetail>(request("GET", `${PULL}?fresh=1`));

/** Line 7 of docs/pricing.md, an added line, which a push after HEAD does not touch. */
const pricing: DraftCommentInput = {
  path: "docs/pricing.md",
  side: "RIGHT",
  line: 7,
  startLine: null,
  body: "Say which currency.",
  headSha: HEAD,
};
/** Line 7 of renderInvoice.ts, which the push after HEAD moves down. */
const invoice: DraftCommentInput = {
  path: "src/invoices/renderInvoice.ts",
  side: "RIGHT",
  line: 7,
  startLine: 6,
  body: "Totals of today?",
  headSha: HEAD,
};
/** A removed line of renderInvoice.ts, still there after the push. */
const removed: DraftCommentInput = {
  path: "src/invoices/renderInvoice.ts",
  side: "LEFT",
  line: 19,
  startLine: null,
  body: "Was this used elsewhere?",
  headSha: HEAD,
};

const addDraft = (input: DraftCommentInput) => request("POST", `${PULL}/drafts`, input);
const submit = (input: Partial<ReviewInput> = {}) =>
  request("POST", `${PULL}/reviews`, { event: "comment", body: "", headSha: HEAD, ...input });
const draftRows = () => store.db.select().from(schema.draftComments).all();

/** GitHub has a newer head, with the push after HEAD. */
function push() {
  const [pr] = fake.github.pulls;
  if (pr) fake.github.pulls = [{ ...pr, headSha: NEWER }];
  fake.github.diffText = sampleDiff(NEWER);
}

describe("drafts", () => {
  it("are stored in Sift with the lines they are on, and shown on the page", async () => {
    const { drafts } = await ok<DraftsResponse>(addDraft(invoice));
    expect(drafts).toMatchObject([
      {
        path: invoice.path,
        side: "RIGHT",
        line: 7,
        startLine: 6,
        body: invoice.body,
        outdated: false,
      },
    ]);
    // Without GitHub too, judged by the head Sift knows.
    fake.github.down = new GitHubError("unavailable", "GitHub could not be reached.");
    const edited = await ok<DraftsResponse>(
      request("PATCH", `${PULL}/drafts/${drafts[0]?.id}`, { body: "Edited", place: null }),
    );
    expect(edited.drafts).toMatchObject([{ body: "Edited", outdated: false }]);
    fake.github.down = null;
    await ok(
      request("PATCH", `${PULL}/drafts/${drafts[0]?.id}`, { body: invoice.body, place: null }),
    );
    expect(draftRows()[0]?.lines.map((line) => line.text)).toEqual([
      "export function renderInvoice(order: Order): string {",
      "  const totals = computeTotals(order.basket, order.coupon);",
    ]);
    expect((await page()).drafts).toMatchObject(drafts.map(({ updatedAt: _, ...rest }) => rest));
    expect(fake.github.calls.some((call) => call.startsWith("addThread"))).toBe(false);
  });

  it("are refused on lines the diff does not show, and on an older head", async () => {
    expect((await refused(addDraft({ ...pricing, line: 40 }), 400)).error).toMatch(
      /not in the diff/,
    );
    expect((await refused(addDraft({ ...pricing, path: "nope.ts" }), 400)).error).toMatch(
      /not in the diff/,
    );
    expect((await refused(addDraft({ ...pricing, startLine: 9 }), 400)).error).toMatch(/startLine/);
    expect((await refused(addDraft({ ...pricing, body: "  " }), 400)).error).toMatch(/empty/);
    push();
    fake.advance(60_000);
    expect(await refused(addDraft(pricing), 409)).toMatchObject({ code: "head-moved" });
    expect(draftRows()).toEqual([]);
  });

  it("are edited, moved and discarded, only by the person who wrote them", async () => {
    const [draft] = (await ok<DraftsResponse>(addDraft(pricing))).drafts;
    const path = `${PULL}/drafts/${draft?.id}`;
    const edited = await ok<DraftsResponse>(
      request("PATCH", path, { body: "Say which currency, please.", place: null }),
    );
    expect(edited.drafts[0]?.body).toBe("Say which currency, please.");

    const moved = await ok<DraftsResponse>(
      request("PATCH", path, {
        body: "Moved",
        place: { path: removed.path, side: "LEFT", line: 19, startLine: null, headSha: HEAD },
      }),
    );
    expect(moved.drafts[0]).toMatchObject({
      path: removed.path,
      side: "LEFT",
      line: 19,
      body: "Moved",
    });
    expect(draftRows()[0]?.lines).toEqual([
      {
        kind: "del",
        oldLine: 19,
        newLine: null,
        text: "    `Shipping: ${money(totals.shippingFeeCents)}`,",
      },
    ]);

    // Somebody else's Sift on the same database cannot change it.
    fake.github.login = "lena-b";
    fake.setToken("token of lena-b");
    fake.advance(120_000);
    await refused(request("PATCH", path, { body: "Mine now", place: null }), 404);
    await ok(request("DELETE", path));
    expect(draftRows()).toHaveLength(1);

    fake.github.login = "dnovak";
    fake.setToken("token");
    fake.advance(120_000);
    expect((await ok<DraftsResponse>(request("DELETE", path))).drafts).toEqual([]);
    // Again: it is gone, which is what was asked.
    await ok(request("DELETE", path));
  });

  it("are changed and discarded while GitHub cannot be reached", async () => {
    await ok(addDraft(pricing));
    await page();
    fake.github.down = new GitHubError("unavailable", "GitHub could not be reached.");
    const [row] = draftRows();
    const path = `${PULL}/drafts/${row?.id}`;
    const { drafts } = await ok<DraftsResponse>(
      request("PATCH", path, { body: "New", place: null }),
    );
    expect(drafts).toMatchObject([{ body: "New", outdated: false }]);
    expect((await ok<DraftsResponse>(request("DELETE", path))).drafts).toEqual([]);
  });

  it("are outdated after a push when their lines changed, and only then", async () => {
    await ok(addDraft(pricing));
    await ok(addDraft(invoice));
    await ok(addDraft(removed));
    push();
    const drafts = (await page()).drafts;
    expect(drafts.map((one) => [one.path, one.line, one.outdated])).toEqual([
      ["docs/pricing.md", 7, false],
      ["src/invoices/renderInvoice.ts", 7, true],
      ["src/invoices/renderInvoice.ts", 19, false],
    ]);
  });
});

describe("a comment sent at once", () => {
  const thread = (over: Partial<ThreadInput> = {}) =>
    request("POST", `${PULL}/threads`, {
      path: "src/invoices/renderInvoice.ts",
      side: "RIGHT",
      line: 7,
      startLine: 6,
      body: "Totals of today?",
      headSha: HEAD,
      ...over,
    });

  it("goes to GitHub on its lines at the head that was shown, and the page is read again", async () => {
    const pr = await ok<PrDetail>(thread());
    expect(fake.github.calls).toContain(
      `addThread 88@${HEAD} src/invoices/renderInvoice.ts:RIGHT:6-7`,
    );
    expect(pr.threads).toMatchObject([
      { path: "src/invoices/renderInvoice.ts", side: "RIGHT", startLine: 6, line: 7 },
    ]);
    expect(pr.threads[0]?.comments[0]).toMatchObject({
      body: "Totals of today?",
      author: user("dnovak"),
    });
    expect(draftRows()).toEqual([]);
  });

  it("discards the draft it replaces once GitHub has it, and only then", async () => {
    const { drafts } = await ok<DraftsResponse>(addDraft(pricing));
    const id = drafts[0]?.id;
    fake.github.commentError = new GitHubError("unavailable", "GitHub could not be reached.");
    await refused(thread({ ...pricing, replacesDraft: id }), 502);
    expect(draftRows()).toHaveLength(1);
    fake.github.commentError = null;
    const pr = await ok<PrDetail>(thread({ ...pricing, replacesDraft: id }));
    expect(pr.drafts).toEqual([]);
    expect(pr.threads).toHaveLength(1);
  });

  it("goes on a file as a whole, and on a removed line", async () => {
    await ok(thread({ path: "docs/pricing.md", line: null, startLine: null, body: "File" }));
    const pr = await ok<PrDetail>(thread({ side: "LEFT", line: 19, startLine: null, body: "Old" }));
    expect(pr.threads.map((one) => [one.path, one.side, one.line])).toEqual([
      ["docs/pricing.md", "RIGHT", null],
      ["src/invoices/renderInvoice.ts", "LEFT", 19],
    ]);
  });

  it("is refused on lines not in the diff, and after a push, without asking GitHub", async () => {
    await refused(thread({ line: 30, startLine: null }), 400);
    await refused(thread({ path: "nope.ts", line: null, startLine: null }), 400);
    push();
    fake.advance(60_000);
    expect(await refused(thread(), 409)).toMatchObject({ code: "head-moved" });
    expect(fake.github.calls.some((call) => call.startsWith("addThread"))).toBe(false);
  });

  it("says why GitHub refused it, and stores nothing", async () => {
    fake.github.pendingReview = { url: "https://github.com/acme/shop/pull/88#pullrequestreview-1" };
    expect(await refused(thread(), 409)).toMatchObject({ code: "github-pending-review" });
    fake.github.pendingReview = null;
    fake.github.commentError = new GitHubError("unavailable", "GitHub could not be reached.");
    expect(await refused(thread(), 502)).toMatchObject({
      code: "github-unavailable",
      error: "GitHub could not be reached.",
    });
  });

  it("is reported as sent when only the read after it fails", async () => {
    await page();
    let reads = 0;
    const original = fake.github.pullRequest.bind(fake.github);
    fake.github.pullRequest = async (...args) => {
      // The read before the write is cached; the one after it fails.
      if (++reads > 0 && fake.github.calls.some((call) => call.startsWith("addThread"))) {
        throw new GitHubError("unavailable", "GitHub could not be reached.");
      }
      return original(...args);
    };
    const pr = await ok<PrDetail>(thread());
    expect(pr.number).toBe(88);
    // The page from before the write is not kept as the current one.
    fake.github.pullRequest = original;
    const next = await ok<PrDetail>(request("GET", PULL));
    expect(next.threads).toHaveLength(1);
  });
});

describe("threads", () => {
  async function openThread(): Promise<string> {
    const pr = await ok<PrDetail>(
      request("POST", `${PULL}/threads`, { ...pricing, body: "Which currency?" }),
    );
    return pr.threads[0]?.id ?? "";
  }

  it("take a reply", async () => {
    const id = await openThread();
    const pr = await ok<PrDetail>(
      request("POST", `${PULL}/threads/${id}/replies`, { body: "Dollars." }),
    );
    expect(pr.threads[0]?.comments.map((comment) => comment.body)).toEqual([
      "Which currency?",
      "Dollars.",
    ]);
  });

  it("are resolved and unresolved", async () => {
    const id = await openThread();
    const resolved = await ok<PrDetail>(
      request("PUT", `${PULL}/threads/${id}/resolved`, { resolved: true }),
    );
    expect(resolved.threads[0]?.isResolved).toBe(true);
    const again = await ok<PrDetail>(
      request("PUT", `${PULL}/threads/${id}/resolved`, { resolved: false }),
    );
    expect(again.threads[0]?.isResolved).toBe(false);
    expect(fake.github.calls).toContain(`setThreadResolved ${id} true`);
  });

  it("are only those of this pull request", async () => {
    await refused(request("POST", `${PULL}/threads/T_other/replies`, { body: "Hi" }), 404);
    await refused(request("PUT", `${PULL}/threads/T_other/resolved`, { resolved: true }), 404);
    expect(fake.github.calls.some((call) => call.startsWith("replyToThread"))).toBe(false);
  });
});

describe("a comment on the pull request", () => {
  it("goes to GitHub", async () => {
    const pr = await ok<PrDetail>(request("POST", `${PULL}/comments`, { body: "Thanks!" }));
    expect(pr.comments.map((comment) => [comment.body, comment.review])).toEqual([
      ["Thanks!", null],
    ]);
  });
});

describe("Discuss", () => {
  const discuss = (decision: string, body = "> Free shipping\n\nWhy before the discount?") =>
    request("POST", `${PULL}/triage/${triageId}/decisions/${decision}/discuss`, { body });

  it("opens a thread on the primary anchor and stores the answer with it", async () => {
    const d1 = TRIAGE.decisions.find((one) => one.id === "d1");
    const anchor = d1?.anchors[0];
    const pr = await ok<PrDetail>(discuss("d1"));
    const thread = pr.threads[0];
    expect(thread).toMatchObject({ path: anchor?.path, side: anchor?.side, line: anchor?.endLine });
    expect(pr.triage?.responses).toMatchObject([
      { decisionId: "d1", role: "reviewer", answer: "discuss", githubThreadId: thread?.id },
    ]);
    expect((await page()).triage?.responses[0]?.githubThreadId).toBe(thread?.id);
  });

  it("is withdrawn like any answer, and the thread stays", async () => {
    await ok(discuss("d1"));
    await ok(
      request("PUT", `${PULL}/triage/${triageId}/decisions/d1`, { role: "reviewer", answer: null }),
    );
    const pr = await page();
    expect(pr.triage?.responses).toEqual([]);
    expect(pr.threads).toHaveLength(1);
  });

  it("stores nothing when GitHub does not take the comment", async () => {
    fake.github.commentError = new GitHubError("unavailable", "GitHub could not be reached.");
    await refused(discuss("d1"), 502);
    expect(store.db.select().from(schema.decisionResponses).all()).toEqual([]);
  });

  it("is a reviewer's, of the triage of the current head", async () => {
    await refused(discuss("nope"), 404);
    await refused(
      request("POST", `${PULL}/triage/${triageId + 1}/decisions/d1/discuss`, { body: "x" }),
      409,
    );
    fake.github.login = "mira-k";
    fake.setToken("token of mira-k");
    fake.advance(120_000);
    expect((await refused(discuss("d1"), 403)).error).toMatch(/reviewers discuss/);
    fake.github.login = "dnovak";
    fake.setToken("token");
    push();
    fake.advance(120_000);
    expect(await refused(discuss("d1"), 409)).toMatchObject({ code: "head-moved" });
    expect(fake.github.calls.some((call) => call.startsWith("addThread"))).toBe(false);
  });
});

describe("submitting a review", () => {
  it("sends the drafts with the verdict and the text in one request, and forgets them", async () => {
    await ok(addDraft(invoice));
    await ok(addDraft(removed));
    const pr = await ok<PrDetail>(submit({ event: "approve", body: "Looks right." }));
    expect(fake.github.reviews).toEqual([
      {
        pullRequestId: "PR_88",
        review: {
          commitOid: HEAD,
          event: "APPROVE",
          body: "Looks right.",
          threads: [
            { path: invoice.path, side: "RIGHT", line: 7, startLine: 6, body: invoice.body },
            { path: removed.path, side: "LEFT", line: 19, startLine: null, body: removed.body },
          ],
        },
      },
    ]);
    expect(pr.drafts).toEqual([]);
    expect(draftRows()).toEqual([]);
    expect(pr.lastReviewedSha).toBe(HEAD);
    expect(pr.reviews.approvedBy).toEqual([user("dnovak")]);
    expect(pr.threads).toHaveLength(2);
    expect(pr.comments).toMatchObject([{ body: "Looks right.", review: "approved" }]);
  });

  it("asks for something to say", async () => {
    expect((await refused(submit(), 400)).error).toMatch(/Write what you think/);
    const changes = { event: "request-changes" } as const;
    expect((await refused(submit(changes), 400)).error).toMatch(/Write what you think/);
    await ok(submit({ ...changes, body: "Handle a missing coupon." }));
    expect(fake.github.reviews[0]?.review.event).toBe("REQUEST_CHANGES");
    await ok(submit({ event: "approve" }));
    expect(fake.github.reviews[1]?.review.event).toBe("APPROVE");
  });

  it("after a push, sends drafts whose lines did not change, once the others are moved or discarded", async () => {
    await ok(addDraft(pricing));
    await ok(addDraft(invoice));
    await ok(addDraft(removed));
    push();
    fake.advance(60_000);
    // The page the person reviewed is of the old head.
    expect(await refused(submit(), 409)).toMatchObject({ code: "head-moved" });

    const drafts = (await page()).drafts;
    expect(await refused(submit({ headSha: NEWER }), 409)).toMatchObject({
      code: "drafts-outdated",
      error: expect.stringMatching(/^1 comment of your review is on lines that changed/),
    });
    expect(fake.github.reviews).toEqual([]);

    const outdated = drafts.find((one) => one.outdated);
    await ok(request("DELETE", `${PULL}/drafts/${outdated?.id}`));
    await ok(submit({ headSha: NEWER }));
    expect(fake.github.reviews[0]?.review).toMatchObject({
      commitOid: NEWER,
      threads: [
        { path: "docs/pricing.md", line: 7 },
        { path: "src/invoices/renderInvoice.ts", side: "LEFT", line: 19 },
      ],
    });
    expect((await page()).lastReviewedSha).toBe(NEWER);
  });

  it("moves an outdated draft to a line of the current diff", async () => {
    await ok(addDraft(invoice));
    push();
    fake.advance(60_000);
    const [draft] = (await page()).drafts;
    const { drafts } = await ok<DraftsResponse>(
      request("PATCH", `${PULL}/drafts/${draft?.id}`, {
        body: invoice.body,
        place: { ...invoice, line: 8, startLine: 6, headSha: NEWER, body: undefined },
      }),
    );
    expect(drafts).toMatchObject([{ line: 8, headSha: NEWER, outdated: false }]);
    await ok(submit({ headSha: NEWER }));
    expect(fake.github.reviews[0]?.review.threads).toMatchObject([{ line: 8, startLine: 6 }]);
  });

  it("is refused while a review is pending on GitHub, which is left alone", async () => {
    await ok(addDraft(pricing));
    fake.github.pendingReview = { url: "https://github.com/acme/shop/pull/88#pullrequestreview-1" };
    const pr = await page();
    expect(pr.pendingReview).toEqual(fake.github.pendingReview);
    expect(await refused(submit({ body: "x" }), 409)).toMatchObject({
      code: "github-pending-review",
    });
    expect(fake.github.calls.some((call) => call.startsWith("submitReview"))).toBe(false);
    expect(draftRows()).toHaveLength(1);
  });

  it("is a comment, not an approval, on one's own pull request", async () => {
    fake.github.login = "mira-k";
    fake.setToken("token of mira-k");
    fake.advance(120_000);
    for (const event of ["approve", "request-changes"] as const) {
      expect(await refused(submit({ event, body: "x" }), 403)).toMatchObject({
        code: "github-own-pull-request",
      });
    }
    await ok(submit({ body: "Notes to myself" }));
  });

  it("keeps the drafts when GitHub does not take it", async () => {
    await ok(addDraft(pricing));
    fake.github.commentError = new GitHubError("unavailable", "GitHub could not be reached.");
    await refused(submit({ body: "x" }), 502);
    expect(draftRows()).toHaveLength(1);
    expect((await page()).lastReviewedSha).toBeNull();
  });
});

describe("every comment write", () => {
  it("is refused when another website sends it", async () => {
    const other = { "sec-fetch-site": "cross-site", origin: "https://evil.example" };
    const writes: [string, string, unknown][] = [
      ["POST", `${PULL}/drafts`, pricing],
      ["PATCH", `${PULL}/drafts/1`, { body: "x", place: null }],
      ["DELETE", `${PULL}/drafts/1`, undefined],
      ["POST", `${PULL}/threads`, { ...pricing }],
      ["POST", `${PULL}/threads/T_1/replies`, { body: "x" }],
      ["PUT", `${PULL}/threads/T_1/resolved`, { resolved: true }],
      ["POST", `${PULL}/comments`, { body: "x" }],
      ["POST", `${PULL}/triage/${triageId}/decisions/d1/discuss`, { body: "x" }],
      ["POST", `${PULL}/reviews`, { event: "comment", body: "x", headSha: HEAD }],
    ];
    for (const [method, path, body] of writes) {
      expect((await request(method, path, body, other)).status, `${method} ${path}`).toBe(403);
    }
    expect(fake.github.calls).toEqual([]);
    expect(draftRows()).toEqual([]);
  });
});
