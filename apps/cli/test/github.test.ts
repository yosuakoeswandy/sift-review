import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  InboxFilters,
  InboxPreferences,
  InboxResponse,
  PrDetail,
  SavedView,
  SessionResponse,
  Triage,
} from "@sift/api-types";
import { GitHubError } from "@sift/github";
import { eq } from "drizzle-orm";
import type { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore, type Store } from "../src/db/open.ts";
import * as schema from "../src/db/schema.ts";
import { Inbox } from "../src/inbox.ts";
import { PullRequestDetails } from "../src/pull-request-detail.ts";
import { saveRepo, saveSnapshot } from "../src/pull-request-store.ts";
import { createApp } from "../src/server.ts";
import { personFrom } from "../src/people.ts";
import { TriageQueue } from "../src/triage/queue.ts";
import { defaultConfig } from "../src/config.ts";
import { dataPaths } from "../src/paths.ts";
import { fakeAccess, snapshot, user, type FakeSetup } from "./fake-github.ts";

const MINUTE = 60_000;
const OFFLINE = new GitHubError("unavailable", "GitHub could not be reached.");

let dir: string;
let store: Store;
let fake: FakeSetup;
let inbox: Inbox;
let app: Hono;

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
    // These tests are about GitHub; tests/queue.test.ts is about triage runs.
    triage: new TriageQueue({
      store,
      paths: dataPaths(dir),
      config: defaultConfig(),
      access: fake.access,
      disabled: "Not in these tests.",
    }),
  });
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

async function get<T>(path: string): Promise<T> {
  const response = await request("GET", path);
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

/** Let the time between two refreshes pass, refresh, and read the inbox. */
async function refreshed(): Promise<InboxResponse> {
  fake.advance(MINUTE);
  await inbox.sync();
  return inbox.read();
}

const numbers = (response: InboxResponse) => response.rows.map((row) => row.number);

describe("the session", () => {
  it("names the token's user and looks the token up once a minute", async () => {
    expect(await get<SessionResponse>("/session")).toEqual({
      viewer: user("dnovak"),
      tokenSource: "gh",
      mode: "local",
      installations: null,
      installUrl: null,
      sample: false,
      problem: null,
    });
    await get("/session");
    expect(fake.github.calls).toEqual(["viewer"]);
    fake.advance(2 * MINUTE);
    await get("/session");
    expect(fake.github.calls).toEqual(["viewer"]);

    // Another account.
    fake.setToken("other");
    fake.github.login = "mira-k";
    fake.advance(2 * MINUTE);
    expect((await get<SessionResponse>("/session")).viewer?.login).toBe("mira-k");
  });

  it("notices signing out and signing in", async () => {
    fake.setToken(null);
    expect(await get("/session")).toEqual({
      viewer: null,
      tokenSource: null,
      mode: "local",
      installations: null,
      installUrl: null,
      sample: false,
      problem: { error: "No token.", code: "github-auth" },
    });
    const response = await request("GET", "/inbox");
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "No token.", code: "github-auth" });
    fake.setToken("token");
    expect((await get<SessionResponse>("/session")).viewer?.login).toBe("dnovak");
    fake.setToken(null);
    fake.advance(2 * MINUTE);
    expect((await get<SessionResponse>("/session")).viewer).toBeNull();
  });

  it("looks the token up again after GitHub refused it", async () => {
    await get("/session");
    fake.github.down = new GitHubError("auth", "Not accepted.");
    expect((await request("GET", "/repos/acme/shop/pulls/1")).status).toBe(401);
    fake.github.down = null;
    await get("/session");
    expect(fake.github.calls).toEqual(["viewer", "pullRequest", "viewer"]);
  });
});

describe("the inbox", () => {
  it("holds the pull requests that involve the person, and why", async () => {
    fake.github.pulls = [
      snapshot(1, { updatedAt: "2026-11-01T00:00:00Z" }),
      snapshot(2, { updatedAt: "2026-11-02T00:00:00Z" }),
      snapshot(3),
    ];
    fake.github.involved = {
      authored: ["PR_1"],
      reviewRequested: ["PR_2"],
      assigned: ["PR_1", "PR_2"],
      reviewed: [],
    };
    const response = await refreshed();
    expect(response.viewer.login).toBe("dnovak");
    expect(response.rows.map((row) => [row.number, row.involvement])).toEqual([
      [2, { authored: false, reviewRequested: true, assigned: true, reviewed: false }],
      [1, { authored: true, reviewRequested: false, assigned: true, reviewed: false }],
    ]);
    expect(response.rows[0]).toMatchObject({
      repo: { owner: "acme", name: "shop" },
      title: "Pull request 2",
      updatedAt: "2026-11-02T00:00:00.000Z",
      triage: { summary: null, stale: false, activeRun: null, lastRun: null },
      decisions: null,
    });
    expect(response.repos).toEqual([
      { owner: "acme", name: "shop", tracked: false, openPullRequests: 2, error: null },
    ]);
    expect(response).toMatchObject({ syncing: false, syncError: null });
    expect(response.syncedAt).toBe(new Date(fake.now()).toISOString());
  });

  it("follows changes on GitHub", async () => {
    fake.github.pulls = [snapshot(1), snapshot(2), snapshot(3)];
    fake.github.involved.reviewRequested = ["PR_1", "PR_2", "PR_3"];
    expect(numbers(await refreshed()).sort()).toEqual([1, 2, 3]);

    // 1 is merged, 2 no longer involves the person, 3 gets a new title, 4 appears.
    fake.github.pulls = [
      snapshot(1, { state: "merged" }),
      snapshot(2),
      snapshot(3, { title: "Better title", headSha: "head2" }),
      snapshot(4),
    ];
    fake.github.involved.reviewRequested = ["PR_3", "PR_4"];
    const after = await refreshed();
    expect(numbers(after).sort()).toEqual([3, 4]);
    expect(after.rows.find((row) => row.number === 3)).toMatchObject({
      title: "Better title",
      headSha: "head2",
    });
    const merged = store.db
      .select()
      .from(schema.pullRequests)
      .where(eq(schema.pullRequests.number, 1))
      .get();
    expect(merged?.state).toBe("merged");
  });

  it("keeps a pull request after the person reviewed it", async () => {
    fake.github.pulls = [snapshot(1)];
    fake.github.involved.reviewRequested = ["PR_1"];
    await refreshed();
    // GitHub drops the request when the review is submitted.
    fake.github.involved.reviewRequested = [];
    fake.github.involved.reviewed = ["PR_1"];
    const [row] = (await refreshed()).rows;
    expect(row?.involvement).toMatchObject({ reviewRequested: false, reviewed: true });
    // Removing its repository does not remove it either.
    await request("PUT", "/repos/acme/shop/tracked");
    const response = await request("DELETE", "/repos/acme/shop/tracked");
    expect(numbers((await response.json()) as InboxResponse)).toEqual([1]);
  });

  it("starts the first refresh by itself and says that it is running", async () => {
    fake.github.pulls = [snapshot(1)];
    fake.github.involved.authored = ["PR_1"];
    const first = await get<InboxResponse>("/inbox");
    expect(first).toMatchObject({ rows: [], syncedAt: null, syncing: true });
    await inbox.sync();
    expect(numbers(await get("/inbox"))).toEqual([1]);
  });

  it("runs one refresh at a time and not right after another", async () => {
    await Promise.all([inbox.sync(), inbox.sync()]);
    await inbox.sync();
    const count = () => fake.github.calls.filter((call) => call === "involvedPullRequests").length;
    expect(count()).toBe(1);
    // Coming back to the window is worth a refresh a minute, the button one in ten seconds.
    fake.advance(11_000);
    expect((await request("POST", "/inbox/sync?auto=1")).status).toBe(200);
    expect(count()).toBe(1);
    expect((await request("POST", "/inbox/sync")).status).toBe(200);
    expect(count()).toBe(2);
    fake.advance(MINUTE);
    await request("POST", "/inbox/sync?auto=1");
    expect(count()).toBe(3);
  });

  it("keeps the last snapshot when GitHub fails, and recovers", async () => {
    fake.github.pulls = [snapshot(1)];
    fake.github.involved.authored = ["PR_1"];
    const good = await refreshed();
    fake.github.down = OFFLINE;
    const failed = await refreshed();
    expect(numbers(failed)).toEqual([1]);
    expect(failed.syncedAt).toBe(good.syncedAt);
    expect(failed.syncError).toEqual({
      error: "GitHub could not be reached.",
      code: "github-unavailable",
    });
    fake.github.down = null;
    expect((await refreshed()).syncError).toBeNull();
  });

  it("waits until a rate limit ends", async () => {
    await inbox.sync();
    fake.github.down = new GitHubError("rate-limited", "Used up.", {
      retryAt: new Date(fake.now() + 10 * MINUTE),
    });
    await refreshed();
    fake.github.calls = [];
    fake.github.down = null;
    expect((await refreshed()).syncError?.code).toBe("github-rate-limited");
    expect(fake.github.calls).toEqual([]);
    fake.advance(10 * MINUTE);
    expect((await refreshed()).syncError).toBeNull();
  });

  it("keeps a pull request that GitHub names but does not describe", async () => {
    fake.github.pulls = [snapshot(1)];
    fake.github.involved.authored = ["PR_1"];
    await refreshed();
    fake.github.unreadable.add("PR_1");
    expect(numbers(await refreshed())).toEqual([1]);
    fake.github.involved.authored = [];
    expect(numbers(await refreshed())).toEqual([]);
  });

  it("belongs to one account", async () => {
    fake.github.pulls = [snapshot(1)];
    fake.github.involved.authored = ["PR_1"];
    await refreshed();
    fake.setToken("other");
    fake.github.login = "mira-k";
    fake.github.involved.authored = [];
    fake.advance(2 * MINUTE);
    expect(await inbox.read()).toMatchObject({ rows: [], syncedAt: null });
    fake.setToken("token");
    fake.github.login = "dnovak";
    fake.advance(2 * MINUTE);
    expect(numbers(await inbox.read())).toEqual([1]);
  });

  it("survives a restart", async () => {
    fake.github.pulls = [snapshot(1)];
    fake.github.involved.authored = ["PR_1"];
    const before = await refreshed();
    const again = await new Inbox(store, fake.access, fake.now).read();
    expect(again).toEqual(before);
  });

  it("abandons a refresh when Sift stops", async () => {
    fake.github.pulls = [snapshot(1)];
    fake.github.involved.authored = ["PR_1"];
    let release: () => void = () => undefined;
    fake.github.hold = new Promise((resolve) => (release = resolve));
    const running = inbox.sync();
    await expect.poll(() => fake.github.calls).toContain("snapshots");
    inbox.close();
    release();
    await running;
    expect(store.db.select().from(schema.pullRequests).all()).toEqual([]);
  });
});

describe("added repositories", () => {
  async function tracked(): Promise<InboxResponse> {
    const response = await request("PUT", "/repos/Acme/SHOP/tracked");
    expect(response.status).toBe(200);
    while ((await inbox.read()).syncing) await inbox.sync();
    return inbox.read();
  }

  it("show all their open pull requests until removed", async () => {
    fake.github.pulls = [snapshot(1), snapshot(2), snapshot(3, { state: "closed" })];
    fake.github.involved.authored = ["PR_1"];
    await inbox.sync();
    const response = await tracked();
    expect(numbers(response).sort()).toEqual([1, 2]);
    expect(response.repos).toEqual([
      { owner: "acme", name: "shop", tracked: true, openPullRequests: 2, error: null },
    ]);
    expect(response.rows.find((row) => row.number === 2)?.involvement).toEqual({
      authored: false,
      reviewRequested: false,
      assigned: false,
      reviewed: false,
    });

    const removed = await request("DELETE", "/repos/acme/shop/tracked");
    const after = (await removed.json()) as InboxResponse;
    expect(numbers(after)).toEqual([1]);
    expect(after.repos[0]?.tracked).toBe(false);
  });

  it("are listed when they have no open pull requests", async () => {
    expect((await tracked()).repos).toEqual([
      { owner: "acme", name: "shop", tracked: true, openPullRequests: 0, error: null },
    ]);
  });

  it("must exist", async () => {
    const response = await request("PUT", "/repos/acme/nope/tracked");
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "github-not-found" });
    expect((await request("PUT", "/repos/acme/../tracked")).status).toBe(404);
    expect((await request("PUT", "/repos/ac%20me/shop/tracked")).status).toBe(400);
  });

  it("that cannot be read do not hide the rest", async () => {
    fake.github.pulls = [snapshot(1)];
    fake.github.involved.authored = ["PR_1"];
    await tracked();
    fake.github.listError = new GitHubError("forbidden", "SSO required.");
    const response = await refreshed();
    expect(numbers(response)).toEqual([1]);
    expect(response.syncError).toBeNull();
    expect(response.repos[0]?.error).toBe("SSO required.");
    fake.github.listError = null;
    expect((await refreshed()).repos[0]?.error).toBeNull();
  });
});

describe("repositories in the database", () => {
  const repo = (nodeId: string, name: string) => ({ nodeId, owner: "acme", name });

  it("keep their pull requests when renamed", () => {
    const { db } = store;
    const before = saveRepo(db, repo("R_1", "shop"));
    expect(saveRepo(db, repo("R_1", "shop"))).toEqual(before);
    expect(saveRepo(db, repo("R_1", "store"))).toMatchObject({ id: before.id, name: "store" });
  });

  it("can swap names", () => {
    const { db } = store;
    const one = saveRepo(db, repo("R_1", "shop"));
    const two = saveRepo(db, repo("R_2", "store"));
    expect(saveRepo(db, repo("R_1", "store")).id).toBe(one.id);
    expect(saveRepo(db, repo("R_2", "shop")).id).toBe(two.id);
    // A new repository takes over a name.
    const three = saveRepo(db, repo("R_3", "shop"));
    expect(three.id).not.toBe(two.id);
    expect(db.select().from(schema.repos).all()).toHaveLength(3);
  });

  it("stored before Sift knew GitHub's ids are adopted", () => {
    const { db } = store;
    const old = db.insert(schema.repos).values({ owner: "acme", name: "shop" }).returning().get();
    expect(saveRepo(db, repo("R_1", "shop"))).toMatchObject({ id: old.id, nodeId: "R_1" });
  });
});

describe("a pull request", () => {
  const path = "/repos/acme/shop/pulls/1";
  const count = (name: string) => fake.github.calls.filter((call) => call === name).length;

  it("is read from GitHub and becomes known by opening it", async () => {
    fake.github.pulls = [snapshot(1)];
    const pr = await get<PrDetail>("/repos/ACME/Shop/pulls/1");
    expect(pr).toMatchObject({
      repo: { owner: "acme", name: "shop" },
      number: 1,
      body: "Why",
      head: { ref: "feature", sha: "head1" },
      base: { ref: "main", sha: "base1" },
      viewedFiles: ["x"],
      drafts: [],
      lastReviewedSha: null,
      triage: null,
      liveDiffError: null,
    });
    expect(pr.liveDiff).toMatchObject({
      headSha: "head1",
      partial: null,
      files: [{ path: "x", additions: 1 }],
    });
    expect(store.db.select().from(schema.pullRequests).all()).toMatchObject([{ number: 1 }]);
    // Opening it does not put it in the inbox.
    expect(store.db.select().from(schema.inboxEntries).all()).toEqual([]);
  });

  it("is cached for ten seconds; its diff as long as the commits stay", async () => {
    fake.github.pulls = [snapshot(1)];
    await Promise.all([get(path), get(path)]);
    await get("/repos/Acme/Shop/pulls/1");
    expect([count("pullRequest"), count("diff")]).toEqual([1, 1]);
    fake.advance(11_000);
    await get(path);
    expect([count("pullRequest"), count("diff")]).toEqual([2, 1]);
    await get(`${path}?fresh=1`);
    expect([count("pullRequest"), count("diff")]).toEqual([3, 1]);

    fake.github.pulls = [snapshot(1, { headSha: "head2" })];
    const pushed = await get<PrDetail>(`${path}?fresh=1`);
    expect([pushed.head.sha, pushed.liveDiff?.headSha]).toEqual(["head2", "head2"]);
    expect(count("diff")).toBe(2);
    fake.github.baseSha = "base2";
    await get(`${path}?fresh=1`);
    expect(count("diff")).toBe(3);
  });

  it("is read again when its diff turns out to be of a newer commit", async () => {
    fake.github.pulls = [snapshot(1)];
    await get(path);
    fake.advance(5_000);
    // Pushed to; the page's data is still cached and the diff is not.
    fake.github.baseSha = "base2";
    fake.github.pulls = [snapshot(1, { headSha: "head2" })];
    const original = fake.github.pullRequest.bind(fake.github);
    let first = true;
    fake.github.pullRequest = async (...args) => {
      const pr = await original(...args);
      if (!first) return pr;
      first = false;
      return { ...pr, snapshot: snapshot(1) };
    };
    const pr = await get<PrDetail>(`${path}?fresh=1`);
    expect([pr.head.sha, pr.liveDiff?.headSha]).toEqual(["head2", "head2"]);
  });

  it("is shown without a diff when GitHub does not give one", async () => {
    fake.github.pulls = [snapshot(1)];
    fake.github.diffError = OFFLINE;
    expect(await get<PrDetail>(path)).toMatchObject({
      title: "Pull request 1",
      liveDiff: null,
      liveDiffError: "GitHub could not be reached.",
    });
    fake.github.diffError = null;
    expect((await get<PrDetail>(path)).liveDiff).not.toBeNull();
  });

  it.each(["pullRequest", "diff"] as const)(
    "is not shown with a diff of another commit when reading the %s again fails",
    async (failing) => {
      fake.github.pulls = [snapshot(1)];
      await get(path);
      // Pushed to; the page's data is still cached and the diff is not.
      fake.advance(5_000);
      fake.github.pulls = [snapshot(1, { headSha: "head2" })];
      fake.github.diffOver = { headSha: "head2" };
      const pullRequest = fake.github.pullRequest.bind(fake.github);
      let reads = 0;
      fake.github.pullRequest = async (...args) => {
        const pr = await pullRequest(...args);
        reads++;
        if (reads === 1) return { ...pr, baseSha: "base2", snapshot: snapshot(1) };
        if (failing === "pullRequest") throw OFFLINE;
        fake.github.diffError = OFFLINE;
        return pr;
      };
      const pr = await get<PrDetail>(`${path}?fresh=1`);
      expect(reads).toBe(2);
      expect(pr.head.sha).toBe(failing === "pullRequest" ? "head1" : "head2");
      expect(pr).toMatchObject({
        liveDiff: null,
        liveDiffError: "GitHub could not be reached.",
      });
    },
  );

  it("says what is missing from the diff of a huge one", async () => {
    fake.github.pulls = [snapshot(1)];
    fake.github.diffOver = { fromFiles: true, listedFiles: 1, omittedPaths: ["x"] };
    const original = fake.github.pullRequest.bind(fake.github);
    fake.github.pullRequest = async (...args) => ({
      ...(await original(...args)),
      changedFiles: 9,
    });
    expect((await get<PrDetail>(path)).liveDiff?.partial).toEqual({
      omittedPaths: ["x"],
      missingFiles: 8,
    });
  });

  it("is not shown to an account that cannot read it", async () => {
    fake.github.pulls = [snapshot(1)];
    await get("/session");
    fake.advance(MINUTE - 5_000);
    await get(path);
    // The other account's first request comes while the answer above is still recent.
    fake.setToken("other");
    fake.github.pulls = [];
    fake.advance(6_000);
    expect((await request("GET", path)).status).toBe(404);
    fake.setToken(null);
    fake.advance(2 * MINUTE);
    expect((await request("GET", path)).status).toBe(401);
  });

  it.each([
    ["auth", 401],
    ["forbidden", 403],
    ["not-found", 404],
    ["rate-limited", 429],
    ["unavailable", 502],
  ] as const)("answers with the right status when GitHub says %s", async (kind, status) => {
    await get("/session");
    fake.github.down = new GitHubError(kind, "Why.");
    const response = await request("GET", path);
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ error: "Why.", code: `github-${kind}` });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("needs a number", async () => {
    for (const number of ["0", "x", "1.5", "99999999999", "4294967296"]) {
      expect((await request("GET", `/repos/acme/shop/pulls/${number}`)).status).toBe(404);
    }
  });
});

describe("a stored triage", () => {
  const fixture = (name: string) =>
    readFileSync(
      fileURLToPath(new URL(`../../../fixtures/acme-shop-88/${name}`, import.meta.url)),
      "utf8",
    );
  const content = fixture("sift-triage.json");
  const triage = JSON.parse(content) as Triage;
  const { headSha } = triage.pr;

  /** What a triage run writes. */
  function store88(): number {
    const { db } = store;
    const pr = saveSnapshot(db, snapshot(88, { headSha }), new Date(fake.now()));
    const diff = db
      .insert(schema.diffs)
      .values({ pullRequestId: pr.id, headSha, content: fixture("pr.diff") })
      .returning()
      .get();
    const run = db
      .insert(schema.triageRuns)
      .values({
        pullRequestId: pr.id,
        headSha,
        status: "succeeded",
        requestedBy: "dnovak",
        provider: "claude",
        model: "m",
      })
      .returning()
      .get();
    db.insert(schema.triages)
      .values({
        pullRequestId: pr.id,
        headSha,
        runId: run.id,
        diffId: diff.id,
        schemaVersion: 1,
        content,
        tier: triage.risk.tier,
        headline: triage.risk.headline,
        filesMustRead: 1,
        filesWorthALook: 2,
        filesSkimOrSkip: 3,
        decisionCount: triage.decisions.length,
        hasWalkthrough: true,
      })
      .run();
    return pr.id;
  }

  it("comes with its diff and the person's answers", async () => {
    const id = store88();
    const triageId = store.db.select().from(schema.triages).get()?.id ?? 0;
    fake.github.pulls = [snapshot(88, { headSha })];
    const answer = {
      pullRequestId: id,
      headSha,
      triageId,
      role: "reviewer",
      answer: "agree",
    } as const;
    store.db
      .insert(schema.decisionResponses)
      .values([
        { ...answer, decisionId: "d1", userLogin: "dnovak" },
        { ...answer, decisionId: "d2", userLogin: "somebody-else" },
        { ...answer, decisionId: "d3", userLogin: "dnovak", headSha: "older", triageId: null },
        // Of an earlier triage of the same head.
        { ...answer, decisionId: "d4", userLogin: "dnovak", triageId: triageId - 1 },
      ])
      .run();
    store.db
      .insert(schema.reviewMarks)
      .values({
        pullRequestId: id,
        userLogin: "dnovak",
        lastReviewedSha: "older",
        viewedStepsTriageId: triageId,
        viewedSteps: ["s1"],
      })
      .run();

    const pr = await get<PrDetail>("/repos/acme/shop/pulls/88");
    expect(pr.triage?.triage).toEqual(triage);
    expect(pr.triage?.diff.files).toHaveLength(11);
    expect(pr.triage).toMatchObject({
      id: triageId,
      provider: "claude",
      model: "m",
      viewedSteps: ["s1"],
    });
    expect(pr.triage?.responses.map((r) => r.decisionId)).toEqual(["d1"]);
    expect(pr.lastReviewedSha).toBe("older");
    expect(pr.triageState).toMatchObject({
      summary: { tier: triage.risk.tier, headSha },
      stale: false,
      activeRun: null,
      lastRun: { status: "succeeded" },
    });
    // The triage's diff is the current one.
    expect([pr.liveDiff, pr.liveDiffError]).toEqual([null, null]);
    expect(fake.github.calls).not.toContain("diff");

    fake.github.involved.reviewRequested = ["PR_88"];
    const [row] = (await refreshed()).rows;
    expect(row?.decisions).toEqual({ total: triage.decisions.length, answered: 1 });
    expect(row?.triage.summary?.headline).toBe(triage.risk.headline);
  });

  it("counts what the description states as answered by the author", async () => {
    store88();
    fake.github.pulls = [snapshot(88, { headSha })];
    fake.github.involved.authored = ["PR_88"];
    const stated = triage.decisions.filter((d) => d.source === "description").length;
    expect(stated).toBeGreaterThan(0);
    expect((await refreshed()).rows[0]?.decisions?.answered).toBe(stated);
  });

  it("is stale after a push and comes with the live diff", async () => {
    const id = store88();
    fake.github.pulls = [snapshot(88, { headSha: "newer" })];
    store.db
      .insert(schema.triageRuns)
      .values({
        pullRequestId: id,
        headSha: "newer",
        status: "running",
        requestedBy: "dnovak",
        provider: "claude",
      })
      .run();
    const pr = await get<PrDetail>("/repos/acme/shop/pulls/88");
    expect(pr.triageState).toMatchObject({
      stale: true,
      summary: { headSha },
      activeRun: { headSha: "newer", status: "running" },
      lastRun: null,
    });
    expect(pr.triage?.diff.headSha).toBe(headSha);
    expect(pr.liveDiff?.headSha).toBe("newer");
  });
});

describe("inbox preferences", () => {
  const filters: InboxFilters = {
    search: "x",
    hiddenRepos: ["acme/web"],
    authors: [],
    excludedAuthors: ["renovate"],
    labels: [],
    reviews: ["none"],
    assignees: [],
    hideDrafts: true,
    sort: "risk-desc",
    group: "repo",
  };
  const read = () => get<InboxPreferences>("/inbox/preferences");

  it("remember the filters, per person", async () => {
    expect(await read()).toEqual({ filters: null, views: [] });
    expect((await request("PUT", "/inbox/filters", filters)).status).toBe(204);
    expect((await read()).filters).toEqual(filters);
    await request("PUT", "/inbox/filters", { ...filters, search: "" });
    expect((await read()).filters?.search).toBe("");
    fake.setToken("other");
    fake.github.login = "mira-k";
    fake.advance(2 * MINUTE);
    expect((await read()).filters).toBeNull();
  });

  it("keep saved views; saving under the same name replaces", async () => {
    const save = async (name: string, value: InboxFilters) =>
      (await (await request("POST", "/views", { name, filters: value })).json()) as SavedView;
    const one = await save(" One ", filters);
    expect(one).toEqual({ id: one.id, name: "One", filters });
    const two = await save("Two", filters);
    expect((await save("One", { ...filters, search: "y" })).id).toBe(one.id);
    expect((await read()).views.map((v) => [v.name, v.filters.search])).toEqual([
      ["One", "y"],
      ["Two", "x"],
    ]);
    expect((await request("DELETE", `/views/${two.id}`)).status).toBe(204);
    expect((await read()).views.map((v) => v.name)).toEqual(["One"]);
  });

  it("refuse what is not a filter", async () => {
    expect((await request("PUT", "/inbox/filters", { ...filters, sort: "x" })).status).toBe(400);
    expect((await request("PUT", "/inbox/filters", { ...filters, extra: 1 })).status).toBe(400);
    expect((await request("POST", "/views", { name: "  ", filters })).status).toBe(400);
    const text = { "content-type": "text/plain" };
    expect((await request("PUT", "/inbox/filters", filters, text)).status).toBe(415);
    const huge = { ...filters, search: "x".repeat(300_000) };
    expect((await request("PUT", "/inbox/filters", huge)).status).toBe(413);
    expect((await read()).filters).toBeNull();
  });
});

describe("requests from other websites", () => {
  const sync = (headers: Record<string, string>) =>
    request("POST", "/inbox/sync", undefined, headers).then((response) => response.status);

  it("cannot change anything", async () => {
    expect(await sync({ origin: "https://evil.example" })).toBe(403);
    expect(await sync({ origin: "null" })).toBe(403);
    expect(await sync({ "sec-fetch-site": "cross-site" })).toBe(403);
    // Another server on this machine.
    expect(await sync({ "sec-fetch-site": "same-site", origin: "http://localhost:3000" })).toBe(
      403,
    );
    expect(fake.github.calls).toEqual([]);
  });

  it("are told apart from the app's own", async () => {
    expect(await sync({ "sec-fetch-site": "same-origin", origin: "http://localhost:7438" })).toBe(
      200,
    );
    expect(await sync({ origin: "http://127.0.0.1:7438" })).toBe(200);
    expect(await sync({})).toBe(200);
  });
});
