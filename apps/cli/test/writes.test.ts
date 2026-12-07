// What a person changes while reviewing: answers to decisions and viewed
// steps, stored in Sift, and viewed files, written to GitHub.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ApiError,
  DecisionResponseInput,
  DecisionResponsesResponse,
  PrDetail,
  Triage,
  ViewedStepsResponse,
} from "@sift/api-types";
import { GitHubError } from "@sift/github";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig } from "../src/config.ts";
import { openStore, type Store } from "../src/db/open.ts";
import * as schema from "../src/db/schema.ts";
import { Inbox } from "../src/inbox.ts";
import { dataPaths } from "../src/paths.ts";
import { PullRequestDetails } from "../src/pull-request-detail.ts";
import { saveSnapshot } from "../src/pull-request-store.ts";
import { markReviewed } from "../src/review-marks.ts";
import { createApp } from "../src/server.ts";
import { personFrom } from "../src/people.ts";
import { ingest } from "../src/triage/ingest.ts";
import { TriageQueue } from "../src/triage/queue.ts";
import { fakeAccess, snapshot, type FakeSetup } from "./fake-github.ts";

const FIXTURE = fileURLToPath(new URL("../../../fixtures/acme-shop-88/", import.meta.url));
const fixture = (name: string) => readFileSync(join(FIXTURE, name), "utf8");
const TRIAGE = JSON.parse(fixture("sift-triage.json")) as Triage;
const HEAD = TRIAGE.pr.headSha;
const PULL = "/repos/acme/shop/pulls/88";

let dir: string;
let store: Store;
let fake: FakeSetup;
let inbox: Inbox;
let app: Hono;
let prId: number;
let triageId: number;

/** Store a triage as a finished run would, replacing one of the same head. */
function storeTriage(headSha = HEAD, triage: Triage = TRIAGE): number {
  const run = store.db
    .insert(schema.triageRuns)
    .values({ pullRequestId: prId, headSha, requestedBy: "dnovak", provider: "claude" })
    .returning()
    .get();
  return ingest(store.db, {
    runId: run.id,
    pullRequestId: prId,
    headSha,
    baseSha: "base1",
    diffText: fixture("pr.diff"),
    triage: { ...triage, pr: { ...triage.pr, headSha } },
    run: {},
    finishedAt: new Date(),
  }).triageId;
}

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
  fake.github.involved.reviewRequested = ["PR_88"];
  prId = saveSnapshot(store.db, pr, new Date(fake.now())).id;
  triageId = storeTriage();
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

async function refused(response: Promise<Response>, status: number): Promise<string> {
  const answer = await response;
  expect(answer.status).toBe(status);
  return ((await answer.json()) as ApiError).error;
}

const answer = (decision: string, input: DecisionResponseInput, triage = triageId) =>
  request("PUT", `${PULL}/triage/${triage}/decisions/${decision}`, input);
const step = (id: string, viewed: boolean, triage = triageId) =>
  request("PUT", `${PULL}/triage/${triage}/steps/${id}`, { viewed });
const file = (path: string, viewed: boolean) =>
  request("PUT", `${PULL}/files/viewed`, { path, viewed });

const page = () => ok<PrDetail>(request("GET", `${PULL}?fresh=1`));
const answers = async () =>
  (await page()).triage?.responses.map((r) => [r.decisionId, r.role, r.answer]);

async function inboxCount() {
  fake.advance(60_000);
  await inbox.sync();
  return (await inbox.read()).rows[0]?.decisions;
}

describe("a reviewer's answer", () => {
  it("is stored for the triage, shown on the page, counted in the inbox, and withdrawn", async () => {
    const set = await ok<DecisionResponsesResponse>(
      answer("d2", { role: "reviewer", answer: "agree" }),
    );
    expect(set.responses).toMatchObject([
      { decisionId: "d2", role: "reviewer", answer: "agree", headSha: HEAD, userLogin: "dnovak" },
    ]);
    // Agreeing again changes nothing.
    await ok(answer("d2", { role: "reviewer", answer: "agree" }));
    await ok(answer("d1", { role: "reviewer", answer: "agree" }));
    expect(await answers()).toEqual([
      ["d2", "reviewer", "agree"],
      ["d1", "reviewer", "agree"],
    ]);
    expect(await inboxCount()).toEqual({ total: 6, answered: 2 });

    const withdrawn = await ok<DecisionResponsesResponse>(
      answer("d2", { role: "reviewer", answer: null }),
    );
    expect(withdrawn.responses.map((r) => r.decisionId)).toEqual(["d1"]);
    expect(await inboxCount()).toEqual({ total: 6, answered: 1 });
    // Withdrawing what is not there is fine too.
    await ok(answer("d2", { role: "reviewer", answer: null }));
  });

  it("is agree: confirming is the author's, and discussing needs its comment", async () => {
    expect(await refused(answer("d2", { role: "author", answer: "confirmed-intended" }), 403)).toBe(
      "Only the author of the pull request confirms a decision.",
    );
    expect(await refused(answer("d2", { role: "author", answer: null }), 403)).toMatch(/author/);
    expect(await refused(answer("d2", { role: "reviewer", answer: "discuss" }), 400)).toMatch(
      /send its comment first/,
    );
    expect(
      await refused(answer("d2", { role: "reviewer", answer: "confirmed-intended" }), 400),
    ).toMatch(/agree/);
    expect(await answers()).toEqual([]);
  });
});

describe("the author's answer", () => {
  beforeEach(() => {
    fake.github.login = "mira-k";
  });

  it("confirms a decision found in the code, and is undone", async () => {
    await ok(answer("d2", { role: "author", answer: "confirmed-intended" }));
    expect(await answers()).toEqual([["d2", "author", "confirmed-intended"]]);
    await ok(answer("d2", { role: "author", answer: null }));
    expect(await answers()).toEqual([]);
  });

  it("is refused as a reviewer's, and for what the description states", async () => {
    expect(await refused(answer("d2", { role: "reviewer", answer: "agree" }), 403)).toMatch(
      /You opened this pull request/,
    );
    expect(await refused(answer("d1", { role: "author", answer: "confirmed-intended" }), 400)).toBe(
      "This decision is stated in the description, so there is nothing to confirm.",
    );
    expect(await refused(answer("d2", { role: "author", answer: "agree" }), 400)).toMatch(
      /confirmed-intended/,
    );
  });

  it("matches the login whatever its case", async () => {
    fake.github.login = "Mira-K";
    await ok(answer("d3", { role: "author", answer: "confirmed-intended" }));
  });
});

describe("answers and marks belong to one triage", () => {
  it("are refused for a triage or a decision the page does not show", async () => {
    expect(
      await refused(answer("d2", { role: "reviewer", answer: "agree" }, triageId + 1), 409),
    ).toMatch(/Reload the page/);
    expect(await refused(step("s1", true, triageId + 1), 409)).toMatch(/Reload/);
    expect(await refused(answer("d99", { role: "reviewer", answer: "agree" }), 404)).toMatch(
      /no decision d99/,
    );
    expect(await refused(step("s99", true), 404)).toMatch(/no step s99/);
    expect((await request("PUT", `${PULL}/triage/x/steps/s1`, { viewed: true })).status).toBe(404);
  });

  it("stay in the database when the same head is triaged again, and the new one shows none", async () => {
    await ok(answer("d2", { role: "reviewer", answer: "agree" }));
    await ok(step("s1", true));
    await ok(step("s2", true));

    const again = storeTriage();
    expect(again).not.toBe(triageId);
    const pr = await page();
    expect(pr.triage).toMatchObject({ id: again, responses: [], viewedSteps: [] });
    expect(await inboxCount()).toEqual({ total: 6, answered: 0 });
    const kept = store.db.select().from(schema.decisionResponses).all();
    expect(kept).toMatchObject([{ decisionId: "d2", triageId, headSha: HEAD }]);

    // Marking a step of the new triage starts a new list.
    expect(await ok<ViewedStepsResponse>(step("s3", true, again))).toEqual({
      viewedSteps: ["s3"],
    });
    await ok(answer("d2", { role: "reviewer", answer: "agree" }, again));
    expect(store.db.select().from(schema.decisionResponses).all()).toHaveLength(2);
  });

  it("stay with an older head after a push", async () => {
    await ok(answer("d2", { role: "reviewer", answer: "agree" }));
    fake.github.pulls = [snapshot(88, { headSha: "newer" })];
    storeTriage("newer");
    const pr = await page();
    expect(pr.triage?.triage.pr.headSha).toBe("newer");
    expect(pr.triage?.responses).toEqual([]);
    expect(store.db.select().from(schema.decisionResponses).all()).toHaveLength(1);
  });
});

describe("viewed steps", () => {
  it("are marked and unmarked, in the walkthrough's order, and shown on the page", async () => {
    expect(await ok<ViewedStepsResponse>(step("s3", true))).toEqual({ viewedSteps: ["s3"] });
    expect(await ok<ViewedStepsResponse>(step("s1", true))).toEqual({
      viewedSteps: ["s1", "s3"],
    });
    expect((await page()).triage?.viewedSteps).toEqual(["s1", "s3"]);
    expect(await ok<ViewedStepsResponse>(step("s3", false))).toEqual({ viewedSteps: ["s1"] });
    const [marks] = store.db.select().from(schema.reviewMarks).all();
    expect(marks).toMatchObject({ viewedStepsTriageId: triageId });
  });

  it("need no GitHub once Sift knows whose token it has", async () => {
    await page();
    fake.advance(10 * 60_000);
    fake.github.down = new GitHubError("unavailable", "GitHub could not be reached.");
    expect(await ok<ViewedStepsResponse>(step("s1", true))).toEqual({ viewedSteps: ["s1"] });
    await ok(answer("d2", { role: "reviewer", answer: "agree" }));
  });

  it("are refused without a walkthrough", async () => {
    const { walkthrough: _none, ...plain } = TRIAGE;
    const id = storeTriage(HEAD, plain);
    expect(await refused(step("s1", true, id), 404)).toMatch(/no step/);
  });
});

describe("viewed files", () => {
  it("are ticked on GitHub and the page is read again", async () => {
    const pr = await ok<PrDetail>(file("src/orders/totals.ts", true));
    expect(fake.github.calls).toContain("setFileViewed PR_88 src/orders/totals.ts true");
    expect(pr.viewedFiles).toEqual(["x", "src/orders/totals.ts"]);
    const after = await ok<PrDetail>(file("x", false));
    expect(after.viewedFiles).toEqual(["src/orders/totals.ts"]);
  });

  it("show what GitHub says, not what Sift last wrote", async () => {
    await ok(file("src/orders/totals.ts", true));
    // A push changed the file, or the person unticked it on github.com.
    fake.github.viewed.get("PR_88")?.delete("src/orders/totals.ts");
    expect((await page()).viewedFiles).toEqual(["x"]);
  });

  it("are reported as made when only the read after the write fails", async () => {
    await page();
    const github = fake.github;
    const write = github.setFileViewed.bind(github);
    github.setFileViewed = async (...args) => {
      await write(...args);
      // Longer than Sift keeps an answer from GitHub.
      fake.advance(30_000);
      github.down = new GitHubError("unavailable", "GitHub could not be reached.");
    };
    const pr = await ok<PrDetail>(file("src/orders/totals.ts", true));
    expect(pr.viewedFiles).toEqual(["x", "src/orders/totals.ts"]);
  });

  it("say why GitHub refused", async () => {
    fake.github.writeError = new GitHubError("forbidden", "Needs Pull requests: read and write.");
    const response = await file("x", false);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Needs Pull requests: read and write.",
      code: "github-forbidden",
    });
    fake.github.writeError = null;
    fake.github.down = new GitHubError("unavailable", "GitHub could not be reached.");
    expect((await file("x", false)).status).toBe(502);
  });

  it("take a path", async () => {
    expect((await request("PUT", `${PULL}/files/viewed`, { viewed: true })).status).toBe(400);
    expect((await request("PUT", `${PULL}/files/viewed`, { path: "", viewed: true })).status).toBe(
      400,
    );
  });
});

describe("the last reviewed commit", () => {
  it("is stored without touching the viewed steps", async () => {
    await ok(step("s1", true));
    markReviewed(store.db, prId, "dnovak", "abc123");
    markReviewed(store.db, prId, "other", "def456");
    const pr = await page();
    expect(pr.lastReviewedSha).toBe("abc123");
    expect(pr.triage?.viewedSteps).toEqual(["s1"]);
  });
});

describe("every write", () => {
  it("is refused when another website sends it", async () => {
    const other = { "sec-fetch-site": "cross-site", origin: "https://evil.example" };
    const writes = [
      () =>
        request(
          "PUT",
          `${PULL}/triage/${triageId}/decisions/d2`,
          { role: "reviewer", answer: "agree" },
          other,
        ),
      () => request("PUT", `${PULL}/triage/${triageId}/steps/s1`, { viewed: true }, other),
      () => request("PUT", `${PULL}/files/viewed`, { path: "x", viewed: false }, other),
    ];
    for (const write of writes) expect((await write()).status).toBe(403);
    expect(store.db.select().from(schema.decisionResponses).all()).toEqual([]);
    expect(store.db.select().from(schema.reviewMarks).all()).toEqual([]);
    expect(fake.github.calls.some((call) => call.startsWith("setFileViewed"))).toBe(false);
  });

  it("takes only JSON", async () => {
    const response = await app.request(`/api${PULL}/triage/${triageId}/steps/s1`, {
      method: "PUT",
      headers: { host: "localhost:7438", "content-type": "text/plain" },
      body: '{"viewed":true}',
    });
    expect(response.status).toBe(415);
  });

  it("is about a pull request Sift has read", async () => {
    store.db.delete(schema.pullRequests).where(eq(schema.pullRequests.id, prId)).run();
    expect(
      (await request("PUT", `${PULL}/triage/${triageId}/steps/s1`, { viewed: true })).status,
    ).toBe(404);
  });
});
