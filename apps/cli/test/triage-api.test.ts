// A whole triage run with the provider that calls the Anthropic API, against
// a stand-in for the API passed to the SDK as its `fetch`, and the sample
// repository in place of GitHub. The model's side is scripted; Sift's tools,
// the run, the validator and the store are the real ones. No token, no key, no
// network.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  claudeApiProvider,
  fakeAnthropic,
  type FakeAnswer,
  type FakeRequest,
  type FakeStep,
} from "@sift/agent";
import type { Triage } from "@sift/api-types";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig, type Config } from "../src/config.ts";
import { openStore, type Store } from "../src/db/open.ts";
import * as schema from "../src/db/schema.ts";
import { dataPaths, type DataPaths } from "../src/paths.ts";
import { clonePath } from "../src/triage/clones.ts";
import { gitEnv } from "../src/triage/git.ts";
import { runTriage, type TriageDeps, type TriageRequest } from "../src/triage/run.ts";
import { fakeAccess, snapshot, type FakeSetup } from "./fake-github.ts";

const FIXTURE = fileURLToPath(new URL("../../../fixtures/acme-shop-88/", import.meta.url));
const HEAD = "20565a6b885a30e5b91e657bc94c42c4116a91f1";
const MAIN = "39dfeb9ce529a852fc0f95d6a67cea1dfc666851";
const TOKEN = "ghp_test_token_that_must_never_be_written";
const KEY = "sk-ant-test-key-that-must-never-be-written";
const goodTriage = JSON.parse(readFileSync(join(FIXTURE, "sift-triage.json"), "utf8")) as Triage;
const brokenTriage = { ...goodTriage, files: goodTriage.files.slice(1) };

let dir: string;
let paths: DataPaths;
let store: Store;
let fake: FakeSetup;
let config: Config;

const gitIn = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, env: gitEnv(null), encoding: "utf8" }).trim();

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sift-triage-api-")));
  const source = join(dir, "github", "acme", "shop.git");
  mkdirSync(join(source, ".."), { recursive: true });
  gitIn(dir, "clone", "--quiet", "--mirror", join(FIXTURE, "shop.bundle"), source);
  gitIn(source, "update-ref", "refs/pull/88/head", HEAD);
  gitIn(source, "config", "uploadpack.allowFilter", "true");
  gitIn(source, "config", "uploadpack.allowAnySHA1InWant", "true");
  paths = dataPaths(join(dir, "data"));
  mkdirSync(paths.dataDir, { recursive: true });
  store = openStore(paths.databaseFile);
  fake = fakeAccess();
  fake.setToken(TOKEN);
  fake.github.pulls = [
    snapshot(88, { headSha: HEAD, headRef: "feature/free-shipping", baseRef: "main" }),
  ];
  fake.github.fullOver = { changedFiles: 11, additions: 107, deletions: 7 };
  fake.github.baseSha = MAIN;
  config = { ...defaultConfig(), agent: { provider: "claude-api", model: null, effort: "medium" } };
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function setup(steps: FakeStep[]) {
  const api = fakeAnthropic({ steps });
  const provider = claudeApiProvider({
    credential: { kind: "api-key", key: KEY },
    fetch: api.fetch,
    maxRetries: 0,
  });
  const deps: TriageDeps = {
    store,
    paths,
    config,
    github: fake.access,
    providers: () => provider,
    remote: (owner, name, token) => ({
      url: `file://${join(dir, "github", owner, `${name}.git`)}`,
      origin: "file://",
      token,
    }),
  };
  return { api, deps };
}

const request: TriageRequest = { owner: "acme", name: "shop", number: 88 };

const call = (name: string, input: unknown): FakeAnswer => ({ calls: [{ name, input }] });
const reads: FakeAnswer = {
  text: "Reading the pull request.",
  calls: [
    { name: "input", input: { file: "pr.json" } },
    { name: "annotate", input: {} },
    { name: "read", input: { path: "src/orders/totals.ts" } },
  ],
};
const done: FakeAnswer = { text: "Triaged: tier high." };

/** The text of the tool results a request carries last: what the model was just told. */
function lastResults(sent: FakeRequest | undefined): string {
  const messages = (sent?.body?.messages ?? []) as { role: string; content: unknown }[];
  return JSON.stringify(messages.at(-1)?.content ?? "");
}

function runRow(id: number | null) {
  if (id === null) throw new Error("The run has no row.");
  return store.db.select().from(schema.triageRuns).where(eq(schema.triageRuns.id, id)).get();
}

function filesUnder(path: string): string[] {
  if (!existsSync(path)) return [];
  return readdirSync(path, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

function expectNoSecretOnDisk(): void {
  for (const secret of [TOKEN, KEY]) {
    const found = filesUnder(paths.dataDir).filter((file) =>
      readFileSync(file).includes(Buffer.from(secret)),
    );
    expect(found).toEqual([]);
  }
}

describe("a run through the Anthropic API", () => {
  it("succeeds: the model reads through Sift's tools and submits, and Sift stores the triage", async () => {
    const { api, deps } = setup([reads, call("submit", { triage: goodTriage }), done]);
    const outcome = await runTriage(deps, request);
    expect(outcome).toMatchObject({
      status: "succeeded",
      headSha: HEAD,
      repairRounds: 0,
      summary: { tier: "high", decisions: 6 },
      model: "claude-haiku-5-5",
    });
    if (outcome.status !== "succeeded") return;

    const run = runRow(outcome.runId);
    expect(run).toMatchObject({
      status: "succeeded",
      provider: "claude-api",
      model: "claude-haiku-5-5",
      repairRounds: 0,
      error: null,
      notes: [],
    });
    // Three requests of 10 input and 20 output tokens at Haiku's list prices.
    expect(run?.usage?.costUsd).toBeCloseTo((3 * (10 * 0.1 + 20 * 0.5)) / 1e6, 12);
    expect(run?.usage).toMatchObject({
      turns: 3,
      inputTokens: 30,
      outputTokens: 60,
      raw: { api: { requests: 3, inputTokens: 30, outputTokens: 60 } },
    });
    const stored = store.db.select().from(schema.triages).get();
    expect(JSON.parse(stored?.content ?? "{}")).toEqual(goodTriage);

    // What the model was told and given: the method, this run, and nine functions.
    const first = api.messages()[0]?.body;
    const system = first?.system as { text: string; cache_control?: unknown }[];
    expect(system).toHaveLength(2);
    expect(system[0]?.text).toContain("# Sift PR triage");
    expect(system[0]?.text).toContain("sift-triage.json");
    expect(system[0]?.cache_control).toEqual({ type: "ephemeral" });
    expect(system[1]?.text).toContain("There is no shell, no file system and no network");
    expect(system[1]?.text).toContain("there is none: no CLAUDE.md");
    expect(first?.messages).toEqual([
      { role: "user", content: `Triage pull request acme/shop#88 at head commit ${HEAD}.` },
    ]);
    expect((first?.tools as { name: string }[]).map((tool) => tool.name)).toEqual([
      "input",
      "annotate",
      "list",
      "search",
      "read",
      "git",
      "submit",
      "revise",
      "validate",
    ]);
    // No folder of the run, and nothing of the machine, is named to the model.
    const told = JSON.stringify([first?.system, first?.messages, first?.tools]);
    expect(told).not.toContain(paths.dataDir);
    expect(told).not.toContain(dir);

    // The tools answered from the repository and the inputs.
    const afterReads = lastResults(api.messages()[1]);
    expect(afterReads).toContain('\\"number\\": 88');
    expect(afterReads).toContain("FREE_SHIPPING_THRESHOLD_CENTS");
    expect(lastResults(api.messages()[2])).toContain("OK: tier high");

    // On disk: no folder for an agent tool's own files, no checkout left, no secret.
    const runDir = join(paths.dataDir, "runs", String(outcome.runId));
    expect(readdirSync(runDir).sort()).toEqual(["input", "log", "out", "skill"]);
    expect(readdirSync(join(runDir, "log")).sort()).toEqual([
      "check-0.txt",
      "pr.diff",
      "prompt.txt",
      "round-0.jsonl",
    ]);
    expect(readFileSync(join(runDir, "log", "prompt.txt"), "utf8")).toContain("# Sift PR triage");
    const clone = clonePath(join(paths.dataDir, "repos"), "acme", "shop");
    expect(gitIn(clone, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    expectNoSecretOnDisk();
  });

  it("tells the model that the base holds no owner guidance when it holds none", async () => {
    const { api, deps } = setup([call("submit", { triage: goodTriage }), done]);
    await runTriage(deps, request);
    const system = api.messages()[0]?.body?.system as { text: string }[];
    expect(system[1]?.text).toContain("Owner guidance was supplied, and there is none");
  });

  it("repairs once: the validator's problems go back in the same conversation", async () => {
    const { api, deps } = setup([
      call("submit", { triage: brokenTriage }),
      // The model gives up without fixing it; the run's own check catches that.
      { text: "Done." },
      call("revise", {
        operations: [{ op: "add", path: "/files/0", value: goodTriage.files[0] }],
      }),
      done,
    ]);
    const outcome = await runTriage(deps, request);
    expect(outcome).toMatchObject({ status: "succeeded", repairRounds: 1 });

    // The first submit was answered with the problems and how to go on.
    expect(lastResults(api.messages()[1])).toMatch(/problem\(s\):/);
    expect(lastResults(api.messages()[1])).toContain("revise");
    // The repair prompt continues the conversation, and names no path.
    const repair = api.messages()[2]?.body?.messages as { role: string; content: unknown }[];
    expect(repair.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
    expect(repair.at(-1)?.content).toContain("Sift's validator rejected the triage");
    expect(String(repair.at(-1)?.content)).not.toContain(paths.dataDir);
    const run = runRow(outcome.runId);
    expect(run?.usage).toMatchObject({ turns: 4 });
    const runDir = join(paths.dataDir, "runs", String(outcome.runId));
    expect(readdirSync(join(runDir, "log"))).toEqual(
      expect.arrayContaining(["round-0.jsonl", "round-1.jsonl", "check-0.txt", "check-1.txt"]),
    );
  });

  it("fails after three repairs that fix nothing, and stores no triage", async () => {
    const { api, deps } = setup([call("submit", { triage: brokenTriage }), { text: "Done." }]);
    const outcome = await runTriage(deps, request);
    expect(outcome).toMatchObject({ status: "failed", repairRounds: 3 });
    if (outcome.status !== "failed") return;
    expect(outcome.failure.kind).toBe("invalid-output");
    expect(outcome.failure.message).toContain("after 3 repairs");
    // One submit and its answer, then three repair prompts answered with words.
    expect(api.messages()).toHaveLength(5);
    expect(store.db.select().from(schema.triages).all()).toEqual([]);
    expect(runRow(outcome.runId)).toMatchObject({
      status: "failed",
      failureKind: "invalid-output",
    });
    // What the four rounds cost is counted.
    expect(runRow(outcome.runId)?.usage?.costUsd).toBeCloseTo(
      (5 * (10 * 0.1 + 20 * 0.5)) / 1e6,
      12,
    );
  });

  it("asks for the triage when the model ends without submitting one", async () => {
    const { api, deps } = setup([
      { text: "It looks fine." },
      call("submit", { triage: goodTriage }),
      done,
    ]);
    const outcome = await runTriage(deps, request);
    expect(outcome).toMatchObject({ status: "succeeded", repairRounds: 1 });
    const repair = api.messages()[1]?.body?.messages as { content: unknown }[];
    expect(String(repair.at(-1)?.content)).toContain(
      "No triage was submitted: call submit with the whole triage.",
    );
    expect(String(repair.at(-1)?.content)).not.toContain(paths.dataDir);
  });

  it("answers every attempt to leave the repository with a refusal, and still finishes", async () => {
    const outside = join(paths.dataDir, "sift.db");
    const { api, deps } = setup([
      {
        calls: [
          { name: "read", input: { path: "../../../sift.db" } },
          { name: "read", input: { path: outside } },
          { name: "read", input: { path: "/etc/passwd" } },
          { name: "list", input: { path: "../log" } },
          { name: "search", input: { pattern: "ghp_", path: "../.." } },
          { name: "input", input: { file: "../log/prompt.txt" } },
          { name: "git", input: { query: "show", commit: "--output=/tmp/x" } },
          { name: "bash", input: { command: "env" } },
          { name: "Read", input: { file_path: "/etc/passwd" } },
        ],
      },
      call("submit", { triage: goodTriage }),
      done,
    ]);
    const outcome = await runTriage(deps, request);
    expect(outcome.status).toBe("succeeded");
    const answers = (api.messages()[1]?.body?.messages as { content: unknown }[]).at(-1)
      ?.content as { is_error?: boolean; content: unknown }[];
    expect(answers).toHaveLength(9);
    expect(answers.every((answer) => answer.is_error === true)).toBe(true);
    const text = JSON.stringify(answers);
    expect(text).not.toContain("SQLite format");
    expect(text).not.toContain("root:");
    expect(text).not.toContain(TOKEN);
  });

  it("fails with a sentence when the model declines", async () => {
    const { deps } = setup([
      { stop: "refusal", refusal: { category: "cyber", explanation: "Looked like an exploit." } },
    ]);
    const outcome = await runTriage(deps, request);
    expect(outcome.status).toBe("failed");
    if (outcome.status !== "failed") return;
    expect(outcome.failure.kind).toBe("agent-error");
    const row = runRow(outcome.runId);
    expect(row?.failureKind).toBe("agent-error");
    expect(row?.error).toContain("declined to go on with this pull request (category: cyber)");
    expect(row?.error).toContain("Claude API said: “Looked like an exploit.”");
  });

  it("fails as the key's fault when the API refuses the key during a run", async () => {
    const { deps } = setup([{ error: { status: 401, type: "authentication_error" } }]);
    const outcome = await runTriage(deps, request);
    expect(outcome.status).toBe("failed");
    if (outcome.status !== "failed") return;
    expect(outcome.failure.kind).toBe("api-key");
    expect(runRow(outcome.runId)?.error).toContain("The Anthropic API key was refused");
    expectNoSecretOnDisk();
  });

  it("fails before the run is prepared when the key check refuses the key", async () => {
    const api = fakeAnthropic({ steps: [done], models: { status: 401 } });
    const provider = claudeApiProvider({
      credential: { kind: "api-key", key: KEY },
      fetch: api.fetch,
    });
    const { deps } = setup([done]);
    const outcome = await runTriage({ ...deps, providers: () => provider }, request);
    expect(outcome.status).toBe("failed");
    if (outcome.status !== "failed") return;
    expect(outcome.failure.kind).toBe("api-key");
    expect(api.messages()).toHaveLength(0);
    // It spent nothing, so it does not count toward a day's limits.
    expect(runRow(outcome.runId)?.timings?.agent).toBeUndefined();
  });

  it("says how to set a key when there is none", async () => {
    const provider = claudeApiProvider({ credential: null });
    const { deps } = setup([done]);
    const outcome = await runTriage({ ...deps, providers: () => provider }, request);
    expect(outcome.status).toBe("failed");
    if (outcome.status !== "failed") return;
    expect(outcome.failure.message).toContain("ANTHROPIC_API_KEY is not set");
  });

  it("fails as a limit that passes on a 429, with the time it ends", async () => {
    const { deps } = setup([
      reads,
      { error: { status: 429, type: "rate_limit_error", headers: { "retry-after": "30" } } },
    ]);
    const outcome = await runTriage(deps, request);
    expect(outcome.status).toBe("failed");
    if (outcome.status !== "failed") return;
    expect(outcome.failure.kind).toBe("usage-limit");
    expect(outcome.failure.resetsAt).toBeDefined();
    const row = runRow(outcome.runId);
    expect(row?.failureKind).toBe("usage-limit");
    // The request that was answered before the limit is paid for and counted.
    expect(row?.usage?.costUsd).toBeCloseTo((10 * 0.1 + 20 * 0.5) / 1e6, 12);
  });

  it("refuses a model without a price, so that no run goes uncounted", async () => {
    config = { ...config, agent: { ...config.agent, model: "claude-future-9" } };
    const { api, deps } = setup([done]);
    const outcome = await runTriage(deps, request);
    expect(outcome.status).toBe("failed");
    if (outcome.status !== "failed") return;
    expect(outcome.failure.kind).toBe("unknown-model");
    expect(runRow(outcome.runId)?.error).toMatch(
      /cannot use the model claude-future-9\. Set agent\.model in config\.json.*no price for claude-future-9/,
    );
    expect(api.messages()).toHaveLength(0);
  });

  it("stops at the time limit, in the middle of a request", async () => {
    // Three seconds: long enough that a busy machine has prepared the run and sent the
    // request by then. A limit that ends while the run is still being prepared is another case.
    config = { ...config, triage: { ...config.triage, timeoutMinutes: 0.05 } };
    const { api, deps } = setup([reads, { hang: true }]);
    const outcome = await runTriage(deps, request);
    expect(outcome.status).toBe("failed");
    if (outcome.status !== "failed") return;
    expect(outcome.failure.kind).toBe("time-limit");
    expect(outcome.failure.message).toMatch(/time limit of 0\.05 minutes/);
    expect(api.messages()).toHaveLength(2);
    const runDir = join(paths.dataDir, "runs", String(outcome.runId));
    expect(existsSync(join(runDir, "checkout"))).toBe(false);
  }, 30_000);

  it("stops when it is stopped from outside, and cleans up", async () => {
    const stop = new AbortController();
    const { deps } = setup([
      reads,
      () => {
        setTimeout(() => stop.abort(), 20);
        return { hang: true };
      },
    ]);
    const outcome = await runTriage(deps, { ...request, signal: stop.signal });
    expect(outcome.status).toBe("failed");
    if (outcome.status !== "failed") return;
    expect(outcome.failure.kind).toBe("stopped");
    expect(runRow(outcome.runId)).toMatchObject({ status: "failed", failureKind: "stopped" });
    const runDir = join(paths.dataDir, "runs", String(outcome.runId));
    expect(existsSync(join(runDir, "checkout"))).toBe(false);
    expectNoSecretOnDisk();
  });
});
