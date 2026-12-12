// The triage queue and what starts a run, with the fake provider in place of
// the agent tool and the sample repository in place of GitHub's git.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FakeRound, FakeScript } from "@sift/agent";
import type { PrDetail, SettingsResponse, TriageQueueResponse, TriageState } from "@sift/api-types";
import { and, eq } from "drizzle-orm";
import type { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig, type Config } from "../src/config.ts";
import { openStore, type Store } from "../src/db/open.ts";
import * as schema from "../src/db/schema.ts";
import { Inbox } from "../src/inbox.ts";
import { dataPaths, type DataPaths } from "../src/paths.ts";
import { PullRequestDetails } from "../src/pull-request-detail.ts";
import { saveSnapshot } from "../src/pull-request-store.ts";
import { startSample } from "../src/sample.ts";
import { createApp } from "../src/server.ts";
import { personFrom } from "../src/people.ts";
import { limitReached, LimitReachedError, type RunLimits } from "../src/triage/limits.ts";
import { SENTENCES, TriageQueue } from "../src/triage/queue.ts";
import {
  fakeAgentByPullRequest,
  fileRemote,
  HEAD,
  MAIN,
  pushTo,
  sampleSource,
  writesTriage,
  type ByPullRequest,
} from "./fake-agent.ts";
import { fakeAccess, snapshot, type FakeSetup } from "./fake-github.ts";

const NUMBERS = [88, 89, 90, 91];

let dir: string;
let source: string;
let paths: DataPaths;
let store: Store;
let fake: FakeSetup;
let config: Config;
let queue: TriageQueue;
let agent: ByPullRequest;
/** What each pull request's next session does; writes a triage by default. */
let behaviour: Map<number, FakeRound[]>;
let gates: Map<number, Gate>;

interface Gate {
  promise: Promise<void>;
  open(): void;
}

function gate(): Gate {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
}

/** Held until the test opens the gate, then writes a triage. */
function held(number: number): FakeRound {
  const g = gate();
  gates.set(number, g);
  return { ...writesTriage, onStart: () => g.promise };
}

/** Runs until it is stopped. */
const hangs: FakeRound = { hang: true };

function makeQueue(over: Partial<ConstructorParameters<typeof TriageQueue>[0]> = {}) {
  return new TriageQueue({
    store,
    paths,
    config,
    access: fake.access,
    providers: () => agent,
    remote: fileRemote(dir),
    ...over,
  });
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sift-queue-")));
  source = sampleSource(dir, NUMBERS);
  paths = dataPaths(join(dir, "data"));
  mkdirSync(paths.dataDir, { recursive: true });
  store = openStore(paths.databaseFile);
  fake = fakeAccess();
  fake.github.pulls = NUMBERS.map((number) =>
    snapshot(number, { headSha: HEAD, headRef: `feature/${number}`, baseRef: "main" }),
  );
  fake.github.fullOver = { changedFiles: 11 };
  fake.github.baseSha = MAIN;
  config = defaultConfig();
  behaviour = new Map();
  gates = new Map();
  agent = fakeAgentByPullRequest((number): FakeScript => ({
    rounds: [behaviour.get(number)?.shift() ?? writesTriage],
  }));
  queue = makeQueue();
});

afterEach(async () => {
  for (const g of gates.values()) g.open();
  await queue.close();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function runs(number?: number) {
  const rows = store.db
    .select({ run: schema.triageRuns, number: schema.pullRequests.number })
    .from(schema.triageRuns)
    .innerJoin(schema.pullRequests, eq(schema.pullRequests.id, schema.triageRuns.pullRequestId))
    .orderBy(schema.triageRuns.id)
    .all();
  return rows.filter((row) => number === undefined || row.number === number).map((row) => row.run);
}

function prRow(number: number) {
  const row = store.db
    .select()
    .from(schema.pullRequests)
    .where(eq(schema.pullRequests.number, number))
    .get();
  if (!row) throw new Error(`No pull request ${number} stored.`);
  return row;
}

function setHead(number: number, headSha: string, over: Parameters<typeof snapshot>[1] = {}) {
  fake.github.pulls = fake.github.pulls.map((pr) =>
    pr.number === number ? { ...pr, headSha, ...over } : pr,
  );
}

/** Store the pull requests, as an inbox refresh or a page would. */
function know(...numbers: number[]) {
  for (const pr of fake.github.pulls) {
    if (numbers.includes(pr.number)) saveSnapshot(store.db, pr, new Date());
  }
}

const ask = (number: number) => queue.ask(fake.access, "acme", "shop", number);
const until = (check: () => void) => vi.waitFor(check, { timeout: 10_000, interval: 20 });
const running = () => runs().find((run) => run.status === "running");

function expectNoWorktree(runId: number) {
  expect(existsSync(join(paths.dataDir, "runs", String(runId), "checkout"))).toBe(false);
}

describe("the queue", () => {
  it("runs one at a time, the person's own requests before automatic ones", async () => {
    queue.start();
    behaviour.set(88, [held(88)]);
    await ask(88);
    await until(() => expect(agent.started).toEqual([88]));

    // Automatic runs for 89 and 90, then the person asks for 91.
    config.triage.auto = true;
    know(89, 90);
    for (const number of [89, 90]) {
      store.db
        .insert(schema.inboxEntries)
        .values({
          userLogin: "dnovak",
          pullRequestId: prRow(number).id,
          authored: false,
          reviewRequested: true,
          assigned: false,
        })
        .run();
    }
    await queue.refreshed("dnovak");
    await ask(91);

    const waiting = queue.queue();
    expect(waiting.map((item) => [item.number, item.run.status, item.run.trigger])).toEqual([
      [88, "running", "asked"],
      [91, "queued", "asked"],
      [89, "queued", "automatic"],
      [90, "queued", "automatic"],
    ]);
    expect(waiting.map((item) => item.run.progress?.ahead ?? null)).toEqual([null, 1, 2, 3]);
    expect(waiting[0]?.run.progress?.phase).toBe("analysing");
    expect(queue.state(prRow(90).id, HEAD).activeRun?.progress).toMatchObject({
      phase: "waiting",
      ahead: 3,
    });

    gates.get(88)?.open();
    await until(() => expect(runs().every((run) => run.status === "succeeded")).toBe(true));
    expect(agent.started).toEqual([88, 91, 89, 90]);
    expect(agent.running.most).toBe(1);
    expect(store.db.select().from(schema.triages).all()).toHaveLength(4);
  });

  it("moves an automatic run up when the person asks for the same head", async () => {
    queue.start();
    behaviour.set(88, [held(88)]);
    await ask(88);
    config.triage.auto = true;
    know(89, 90);
    for (const number of [89, 90]) {
      store.db
        .insert(schema.inboxEntries)
        .values({
          userLogin: "dnovak",
          pullRequestId: prRow(number).id,
          authored: false,
          reviewRequested: true,
          assigned: false,
        })
        .run();
    }
    await queue.refreshed("dnovak");
    await ask(90);
    expect(runs(90)).toHaveLength(1);
    expect(queue.queue().map((item) => item.number)).toEqual([88, 90, 89]);
  });

  it("replaces a running run when the pull request gets a newer head", async () => {
    queue.start();
    behaviour.set(88, [hangs]);
    await ask(88);
    await until(() => expect(agent.started).toEqual([88]));
    const first = runs(88)[0];

    const newer = pushTo(source, 88);
    setHead(88, newer);
    await ask(88);
    await until(() =>
      expect(runs(88).map((run) => run.status)).toEqual(["superseded", "succeeded"]),
    );
    expect(runs(88)[1]?.headSha).toBe(newer);
    expect(runs(88)[0]?.error).toBeNull();
    expectNoWorktree(first?.id ?? 0);
    const triages = store.db.select().from(schema.triages).all();
    expect(triages.map((triage) => triage.headSha)).toEqual([newer]);
  });

  it("replaces a queued run of an older head", async () => {
    queue.start();
    behaviour.set(88, [held(88)]);
    await ask(88);
    await ask(89);
    const newer = pushTo(source, 89);
    setHead(89, newer);
    await ask(89);
    expect(runs(89).map((run) => [run.status, run.headSha])).toEqual([
      ["superseded", HEAD],
      ["queued", newer],
    ]);
    gates.get(88)?.open();
    await until(() => expect(runs(89)[1]?.status).toBe("succeeded"));
    // The superseded one never ran.
    expect(agent.started).toEqual([88, 89]);
  });

  it("runs the new head when the head moved while a run waited", async () => {
    queue.start();
    behaviour.set(88, [held(88)]);
    await ask(88);
    await ask(89);
    // Pushed to, and nobody looked at it since.
    const newer = pushTo(source, 89);
    setHead(89, newer);
    gates.get(88)?.open();
    await until(() =>
      expect(runs(89).map((run) => [run.status, run.headSha])).toEqual([
        ["superseded", HEAD],
        ["succeeded", newer],
      ]),
    );
    expect(runs(89)[1]?.trigger).toBe("asked");
    expect(runs(89)[0]?.notes[0]).toMatch(/moved .* while the run waited/);
  });

  it("cancels a running run and then runs the next", async () => {
    queue.start();
    behaviour.set(88, [hangs]);
    await ask(88);
    await ask(89);
    await until(() => expect(running()?.pullRequestId).toBe(prRow(88).id));

    expect(queue.cancel(prRow(88).id)).toBe(true);
    await until(() => expect(runs(89)[0]?.status).toBe("succeeded"));
    const [cancelled] = runs(88);
    expect(cancelled).toMatchObject({
      status: "failed",
      failureKind: "cancelled",
      error: SENTENCES.cancelled,
    });
    expectNoWorktree(cancelled?.id ?? 0);
    const state = queue.state(prRow(88).id, HEAD);
    expect(state.activeRun).toBeNull();
    expect(state.lastRun).toMatchObject({ failureKind: "cancelled" });
  });

  it("cancels a queued run before it starts", async () => {
    queue.start();
    behaviour.set(88, [held(88)]);
    await ask(88);
    await ask(89);
    expect(queue.cancel(prRow(89).id)).toBe(true);
    expect(runs(89)[0]).toMatchObject({ status: "failed", failureKind: "cancelled" });
    gates.get(88)?.open();
    await queue.idle();
    expect(agent.started).toEqual([88]);
    expect(queue.cancel(prRow(89).id)).toBe(false);
  });

  it("marks runs left running as failed at start, and runs what was queued", async () => {
    know(88, 89);
    const insert = (number: number, status: "running" | "queued") =>
      store.db
        .insert(schema.triageRuns)
        .values({
          pullRequestId: prRow(number).id,
          headSha: HEAD,
          status,
          requestedBy: "dnovak",
          provider: "claude",
        })
        .run();
    insert(88, "running");
    insert(89, "queued");
    queue.start();
    expect(runs(88)[0]).toMatchObject({
      status: "failed",
      failureKind: "interrupted",
      error: SENTENCES.interrupted,
    });
    await queue.idle();
    expect(runs(89)[0]?.status).toBe("succeeded");
    expect(agent.started).toEqual([89]);
  });

  it("stops the running run when Sift closes, and starts no other", async () => {
    queue.start();
    behaviour.set(88, [hangs]);
    await ask(88);
    await ask(89);
    await until(() => expect(agent.started).toEqual([88]));
    await queue.close();
    const [stopped] = runs(88);
    expect(stopped).toMatchObject({
      status: "failed",
      failureKind: "interrupted",
      error: SENTENCES.closed,
    });
    expectNoWorktree(stopped?.id ?? 0);
    expect(runs(89)[0]?.status).toBe("queued");
    expect(agent.started).toEqual([88]);
  });

  it("keeps the failure of a run with its kind", async () => {
    queue.start();
    behaviour.set(88, [
      {
        failure: {
          kind: "usage-limit",
          message: "You reached the usage limit. It resets at 18:00.",
          resetsAt: "2026-12-02T18:00:00Z",
        },
      },
    ]);
    await ask(88);
    await queue.idle();
    expect(queue.state(prRow(88).id, HEAD).lastRun).toMatchObject({
      status: "failed",
      failureKind: "usage-limit",
      error: "You reached the usage limit. It resets at 18:00.",
      costUsd: 0.01,
    });
  });
});

describe("opening a pull request's page", () => {
  let details: PullRequestDetails;
  const open = (number: number) => details.read("acme", "shop", number, true);

  beforeEach(() => {
    details = new PullRequestDetails(store, fake.access, fake.now, queue);
    queue.start();
  });

  it("starts a run when its head has none, and shows it", async () => {
    behaviour.set(88, [held(88)]);
    const page = await open(88);
    expect(page.triageState.activeRun).toMatchObject({ trigger: "opened", headSha: HEAD });
    expect(page.triageState.activeRun?.progress?.phase).toMatch(/preparing|analysing/);
    // Not again while it runs.
    await open(88);
    expect(runs(88)).toHaveLength(1);

    gates.get(88)?.open();
    await queue.idle();
    const done = await open(88);
    expect(done.triageState).toMatchObject({ activeRun: null, summary: { headSha: HEAD } });
    expect(done.triage?.provider).toBe("claude");
    expect(done.triage?.model).toBe("fake-model-1");
    // Not again once there is a triage.
    await open(88);
    expect(runs(88)).toHaveLength(1);
  });

  it("starts no second run for a head whose last run failed", async () => {
    behaviour.set(88, [{ failure: { kind: "agent-error", message: "It broke." } }]);
    await open(88);
    await queue.idle();
    await open(88);
    expect(runs(88).map((run) => run.status)).toEqual(["failed"]);
  });

  it("starts a run for a new head after a push", async () => {
    await open(88);
    await queue.idle();
    const newer = pushTo(source, 88);
    setHead(88, newer);
    const page = await open(88);
    expect(page.triageState).toMatchObject({
      stale: true,
      summary: { headSha: HEAD },
      activeRun: { headSha: newer, trigger: "opened" },
    });
    await queue.idle();
    expect(runs(88).map((run) => run.status)).toEqual(["succeeded", "succeeded"]);
  });

  it("starts none for a merged or closed pull request", async () => {
    setHead(88, HEAD, { state: "merged" });
    setHead(89, HEAD, { state: "closed" });
    await open(88);
    await open(89);
    expect(runs()).toEqual([]);
  });

  it("starts none while the agent tool cannot run", async () => {
    agent = fakeAgentByPullRequest(() => ({ rounds: [writesTriage] }), {
      ok: false,
      failure: { kind: "not-signed-in", message: "Claude Code is not signed in." },
    });
    await queue.close();
    queue = makeQueue();
    queue.start();
    details = new PullRequestDetails(store, fake.access, fake.now, queue);
    await open(88);
    expect(runs()).toEqual([]);
    expect(await queue.check()).toMatchObject({
      ok: false,
      message: "Claude Code is not signed in.",
    });
  });
});

describe("asking for a run", () => {
  beforeEach(() => queue.start());

  it("runs again after a failure and for a head that has a triage", async () => {
    behaviour.set(88, [{ failure: { kind: "agent-error", message: "It broke." } }]);
    await ask(88);
    await queue.idle();
    await ask(88);
    await queue.idle();
    await ask(88);
    await queue.idle();
    expect(runs(88).map((run) => run.status)).toEqual(["failed", "succeeded", "succeeded"]);
    expect(store.db.select().from(schema.triages).all()).toHaveLength(1);
  });

  it("runs for a merged pull request", async () => {
    setHead(88, HEAD, { state: "merged" });
    await ask(88);
    await queue.idle();
    expect(runs(88)[0]?.status).toBe("succeeded");
  });

  it("joins a run of the same head that is already active", async () => {
    behaviour.set(88, [held(88)]);
    await ask(88);
    await ask(88);
    expect(runs(88)).toHaveLength(1);
  });
});

describe("an inbox refresh with automatic triage", () => {
  let inbox: Inbox;

  beforeEach(() => {
    inbox = new Inbox(store, fake.access, fake.now, queue);
    fake.github.involved = {
      authored: ["PR_90"],
      reviewRequested: ["PR_88", "PR_89"],
      assigned: [],
      reviewed: [],
    };
    queue.start();
  });
  afterEach(() => inbox.close());

  it("triages the pull requests that request the person's review", async () => {
    config.triage.auto = true;
    await inbox.sync();
    await until(() => expect(runs().length).toBe(2));
    await queue.idle();
    expect(runs().map((run) => [run.trigger, run.status])).toEqual([
      ["automatic", "succeeded"],
      ["automatic", "succeeded"],
    ]);
    expect(runs(90)).toEqual([]);
    // The next refresh finds triages and starts nothing.
    fake.advance(60_000);
    await inbox.sync();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(runs()).toHaveLength(2);
  });

  it("triages nothing when it is off, or off for the repository", async () => {
    await inbox.sync();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(runs()).toEqual([]);

    config.triage.auto = true;
    store.db.update(schema.repos).set({ autoTriage: false }).run();
    fake.advance(60_000);
    await inbox.sync();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(runs()).toEqual([]);
  });

  it("follows a repository that turns it on", async () => {
    await inbox.sync();
    store.db
      .update(schema.repos)
      .set({ autoTriage: true })
      .where(and(eq(schema.repos.owner, "acme"), eq(schema.repos.name, "shop")))
      .run();
    fake.advance(60_000);
    await inbox.sync();
    await until(() => expect(runs().length).toBe(2));
  });
});

describe("the routes", () => {
  let app: Hono;

  beforeEach(() => {
    app = createApp({
      version: "0.0.0",
      store,
      webDir: dir,
      person: personFrom(
        store,
        fake.access,
        new Inbox(store, fake.access, fake.now, queue),
        new PullRequestDetails(store, fake.access, fake.now, queue),
      ),
      triage: queue,
    });
    queue.start();
  });

  const call = (method: string, path: string, headers: Record<string, string> = {}) =>
    Promise.resolve(
      app.request(`/api${path}`, { method, headers: { host: "localhost", ...headers } }),
    );
  const triagePath = (number: number) => `/repos/acme/shop/pulls/${number}/triage`;

  it("ask for a run, read it and the queue, and cancel it", async () => {
    behaviour.set(88, [hangs]);
    const asked = await call("POST", triagePath(88));
    expect(asked.status).toBe(202);
    expect(((await asked.json()) as TriageState).activeRun?.trigger).toBe("asked");
    await until(() => expect(running()).toBeDefined());

    const state = (await (await call("GET", triagePath(88))).json()) as TriageState;
    expect(state.activeRun?.status).toBe("running");
    const listed = (await (await call("GET", "/triage/queue")).json()) as TriageQueueResponse;
    expect(listed.runs.map((item) => [item.repo, item.number])).toEqual([
      [{ owner: "acme", name: "shop" }, 88],
    ]);

    const cancelled = await call("DELETE", triagePath(88));
    expect(cancelled.status).toBe(200);
    await queue.idle();
    const after = (await (await call("GET", triagePath(88))).json()) as TriageState;
    expect(after.lastRun).toMatchObject({ failureKind: "cancelled" });
  });

  it("refuse requests that another website sends", async () => {
    const other = { "sec-fetch-site": "cross-site", origin: "https://evil.example" };
    expect((await call("POST", triagePath(88), other)).status).toBe(403);
    know(88);
    expect((await call("DELETE", triagePath(88), other)).status).toBe(403);
    expect(runs()).toEqual([]);
  });

  it("answer 404 for a pull request Sift has not read", async () => {
    expect((await call("GET", triagePath(77))).status).toBe(404);
    expect((await call("DELETE", triagePath(77))).status).toBe(404);
  });

  it("say what config.json says and whether the tool can run", async () => {
    const settings = (await (await call("GET", "/settings")).json()) as SettingsResponse;
    expect(settings).toMatchObject({
      configFile: paths.configFile,
      provider: "claude",
      providerLabel: "Fake agent",
      providerTested: true,
      model: "fake-default",
      modelIsDefault: true,
      autoTriage: false,
      timeoutMinutes: 20,
      check: { ok: true, version: "1.0.0", message: null },
      triageDisabled: null,
      // One person's Sift: an agent tool on their login, and nothing is counted.
      agentTool: true,
      spending: null,
    });
  });
});

describe("the limits of a day", () => {
  let now: Date;
  const NONE: RunLimits = { runsPerDay: null, runsPerPersonPerDay: null, usdPerDay: null };

  function limited(limits: Partial<RunLimits>) {
    queue = makeQueue({ limits: { ...NONE, ...limits }, now: () => now });
    queue.start();
  }
  const done = async (...numbers: number[]) => {
    for (const number of numbers) await ask(number);
    await queue.idle();
  };

  beforeEach(() => {
    now = new Date("2026-12-07T19:00:00Z");
  });

  it("refuse a run that is asked for, say when the day ends, and start again the next day", async () => {
    limited({ runsPerDay: 2 });
    await done(88, 89);
    const refused = ask(90);
    await expect(refused).rejects.toThrow(LimitReachedError);
    await expect(refused).rejects.toThrow(
      "This Sift has reached its limit of 2 runs a day, so it starts no more today. It starts runs again at 00:00 UTC, in 5 hours.",
    );
    expect(runs(90)).toEqual([]);

    // Opening a page starts none either, without a word: asking says why.
    know(91);
    await queue.opened(prRow(91), "dnovak");
    expect(runs(91)).toEqual([]);

    now = new Date("2026-12-08T00:00:01Z");
    await done(90);
    expect(runs(90).map((run) => run.status)).toEqual(["succeeded"]);
  });

  it("stop automatic runs first, and leave the rest of the day to runs people ask for", async () => {
    limited({ runsPerDay: 5 });
    // Four runs: at four fifths of the limit.
    await done(88, 89);
    await done(88, 89);
    config.triage.auto = true;
    know(90);
    store.db
      .insert(schema.inboxEntries)
      .values({
        userLogin: "dnovak",
        pullRequestId: prRow(90).id,
        authored: false,
        reviewRequested: true,
        assigned: false,
      })
      .run();
    await queue.refreshed("dnovak");
    expect(runs(90)).toEqual([]);

    await done(90);
    expect(runs(90).map((run) => [run.trigger, run.status])).toEqual([["asked", "succeeded"]]);
    await expect(ask(91)).rejects.toThrow(/limit of 5 runs a day/);
  });

  it("count each person's own runs", async () => {
    limited({ runsPerPersonPerDay: 1 });
    await done(88);
    await expect(ask(89)).rejects.toThrow(
      "You have reached this Sift's limit of 1 run a day for one person. You can start runs again at 00:00 UTC, in 5 hours.",
    );
    // Somebody else still may.
    const limits = { ...NONE, runsPerPersonPerDay: 1 };
    expect(limitReached(store.db, limits, { login: "ruth", trigger: "asked" }, now)).toBeNull();
    expect(limitReached(store.db, limits, { login: "DNovak", trigger: "asked" }, now)?.limit).toBe(
      "runsPerPersonPerDay",
    );
  });

  it("count the money the agent tool reported", async () => {
    limited({ usdPerDay: 0.02 });
    // The fake agent reports a cent a run.
    await done(88, 89);
    await expect(ask(90)).rejects.toThrow(
      "This Sift has spent $0.02 on runs today, and its limit is $0.02 a day, so it starts no more today. It starts runs again at 00:00 UTC, in 5 hours.",
    );
  });

  it("start no waiting run once the money of the day is spent", async () => {
    limited({ usdPerDay: 0.02 });
    // Three runs queued while nothing is spent yet; each costs a cent.
    behaviour.set(88, [held(88)]);
    await ask(88);
    await until(() => expect(running()).toBeDefined());
    await ask(89);
    await ask(90);
    expect(runs().map((run) => run.status)).toEqual(["running", "queued", "queued"]);
    gates.get(88)?.open();
    await queue.idle();
    expect(runs(88)[0]?.status).toBe("succeeded");
    expect(runs(89)[0]?.status).toBe("succeeded");
    expect(runs(90)[0]).toMatchObject({
      status: "failed",
      failureKind: "usage-limit",
      error:
        "This Sift has spent $0.02 on runs today, and its limit is $0.02 a day, so it starts no more today. It starts runs again at 00:00 UTC, in 5 hours.",
    });
    expect(agent.started).toEqual([88, 89]);
  });

  it("leave a waiting run of an older head in place when a new one is refused", async () => {
    // Not started, so what is asked for waits.
    queue = makeQueue({ limits: { ...NONE, usdPerDay: 1 }, now: () => now });
    await ask(89);
    // Then a run of another pull request spends the day's money.
    know(88);
    store.db
      .insert(schema.triageRuns)
      .values({
        pullRequestId: prRow(88).id,
        headSha: HEAD,
        status: "succeeded",
        requestedBy: "dnovak",
        provider: "claude",
        usage: { costUsd: 1 },
        timings: { agent: 1 },
        startedAt: now,
        finishedAt: now,
      })
      .run();
    setHead(89, "f".repeat(40));
    await expect(ask(89)).rejects.toThrow(/its limit is \$1.00 a day/);
    expect(runs(89).map((run) => [run.headSha, run.status])).toEqual([[HEAD, "queued"]]);
  });

  it("try one automatic run a refresh once a limit refuses them", async () => {
    const lines: string[] = [];
    queue = makeQueue({
      limits: { ...NONE, runsPerDay: 1 },
      now: () => now,
      log: (event) => lines.push(event),
    });
    queue.start();
    await done(88);
    config.triage.auto = true;
    know(89, 90, 91);
    for (const number of [89, 90, 91]) {
      store.db
        .insert(schema.inboxEntries)
        .values({
          userLogin: "dnovak",
          pullRequestId: prRow(number).id,
          authored: false,
          reviewRequested: true,
          assigned: false,
        })
        .run();
    }
    await queue.refreshed("dnovak");
    expect(lines.filter((line) => line === "run.refused")).toHaveLength(1);
  });

  it("say in the log when a run's cost is unknown, so the money limit cannot count it", async () => {
    const lines: { event: string; fields: Record<string, unknown> }[] = [];
    queue = makeQueue({
      limits: { ...NONE, usdPerDay: 1 },
      now: () => now,
      log: (event, fields = {}) => lines.push({ event, fields }),
    });
    queue.start();
    behaviour.set(88, [
      {
        ...writesTriage,
        usage: {
          costUsd: null,
          turns: 3,
          inputTokens: 300,
          outputTokens: 60,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          planUtilization: null,
          raw: { callsWithoutCredits: 2 },
        },
      },
    ]);
    await done(88, 89);
    const unknown = lines.filter((line) => line.event === "run.cost_unknown");
    expect(unknown).toHaveLength(1);
    expect(unknown[0]?.fields.message).toMatch(
      /^2 model call\(s\) of this run reported no complete cost/,
    );
  });

  it("count a run whose agent started, even when its round failed unexpectedly", async () => {
    limited({ runsPerDay: 1 });
    behaviour.set(88, [
      {
        onStart: () => {
          throw new Error("The tool's process could not be watched.");
        },
      },
    ]);
    await done(88);
    expect(runs(88)[0]).toMatchObject({ status: "failed", failureKind: "agent-error" });
    await expect(ask(89)).rejects.toThrow(/limit of 1 run a day/);
  });

  it("do not count a run that ended before its agent started, and join a run that waits", async () => {
    limited({ runsPerDay: 1 });
    behaviour.set(88, [held(88)]);
    await ask(88);
    await until(() => expect(running()).toBeDefined());
    // The same head again is the same run.
    await expect(ask(88)).resolves.toBeDefined();
    expect(runs(88)).toHaveLength(1);
    gates.get(88)?.open();
    await queue.idle();

    // The next day, GitHub's git cannot be read: that run spent nothing.
    now = new Date("2026-12-08T10:00:00Z");
    rmSync(source, { recursive: true, force: true });
    await done(89);
    expect(runs(89)[0]).toMatchObject({ status: "failed", failureKind: "git" });
    await expect(ask(90)).resolves.toBeDefined();
    await queue.idle();
  });

  it("answer a refused request with 429 and show the day's and the month's runs in the settings", async () => {
    limited({ runsPerDay: 2, usdPerDay: 5 });
    const app = createApp({
      version: "0.0.0",
      store,
      webDir: dir,
      person: personFrom(
        store,
        fake.access,
        new Inbox(store, fake.access, fake.now, queue),
        new PullRequestDetails(store, fake.access, fake.now, queue),
      ),
      triage: queue,
    });
    const call = (method: string, path: string) =>
      Promise.resolve(app.request(`/api${path}`, { method, headers: { host: "localhost" } }));
    // One run last month, by somebody else.
    now = new Date("2026-11-30T23:00:00Z");
    await done(91);
    store.db.update(schema.triageRuns).set({ requestedBy: "ruth", trigger: "automatic" }).run();
    now = new Date("2026-12-06T12:00:00Z");
    await done(88);
    now = new Date("2026-12-07T19:00:00Z");
    await done(88, 89);

    const refused = await call("POST", "/repos/acme/shop/pulls/90/triage");
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe(String(5 * 60 * 60));
    expect(await refused.json()).toEqual({
      error:
        "This Sift has reached its limit of 2 runs a day, so it starts no more today. It starts runs again at 00:00 UTC, in 5 hours.",
      code: "limit-reached",
    });

    const settings = (await (await call("GET", "/settings")).json()) as SettingsResponse;
    expect(settings.spending).toEqual({
      today: { runs: 2, costUsd: 0.02, runsWithoutCost: 0 },
      month: { runs: 3, costUsd: 0.03, runsWithoutCost: 0 },
      people: [
        {
          login: "dnovak",
          runsToday: 2,
          runsThisMonth: 3,
          automaticThisMonth: 0,
          costUsdThisMonth: 0.03,
        },
      ],
      limits: { runsPerDay: 2, runsPerPersonPerDay: null, usdPerDay: 5 },
      limitNames: {
        runsPerDay: "SIFT_LIMIT_RUNS_PER_DAY",
        runsPerPersonPerDay: "SIFT_LIMIT_RUNS_PER_PERSON_PER_DAY",
        usdPerDay: "SIFT_LIMIT_USD_PER_DAY",
      },
      automaticShare: 0.8,
      dayEnds: "2026-12-08T00:00:00.000Z",
    });
    // Nothing of a repository in it.
    expect(JSON.stringify(settings.spending)).not.toMatch(/acme|shop|title/i);
  });
});

describe("sample mode", () => {
  it("never starts a run", async () => {
    const running = await startSample({ port: 0, poll: false });
    try {
      const at = (path: string, method = "GET") => fetch(`${running.url}/api${path}`, { method });
      const before = running.store.db.select().from(schema.triageRuns).all();
      // 90 has never been triaged.
      const page = (await (await at("/repos/acme/shop/pulls/90")).json()) as PrDetail;
      expect(page.triageState.activeRun).toBeNull();
      const asked = await at("/repos/acme/shop/pulls/90/triage", "POST");
      expect(asked.status).toBe(409);
      // 92's made-up run stays running: nothing recovers it.
      expect(running.store.db.select().from(schema.triageRuns).all()).toEqual(before);
      const settings = (await (await at("/settings")).json()) as SettingsResponse;
      expect(settings.check).toBeNull();
      expect(settings.triageDisabled).toMatch(/sample data/);
    } finally {
      await running.close();
    }
  });
});
