// A whole triage run with the provider that runs Copilot through its SDK,
// against a stand-in for the SDK, and the sample repository in place of
// GitHub. The model's side is scripted; Sift's tools, the run, the validator
// and the store are the real ones. No runtime, no token, no network.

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
  copilotSdkProvider,
  fakeCopilot,
  USD_PER_AI_CREDIT,
  type FakeCopilotRound,
} from "@sift/agent";
import type { Triage } from "@sift/api-types";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { defaultConfig, type Config } from "../src/config.ts";
import { openStore, type Store } from "../src/db/open.ts";
import * as schema from "../src/db/schema.ts";
import { dataPaths, type DataPaths } from "../src/paths.ts";
import { gitEnv } from "../src/triage/git.ts";
import { runTriage, type TriageDeps, type TriageRequest } from "../src/triage/run.ts";
import { fakeAccess, snapshot, type FakeSetup } from "./fake-github.ts";

const FIXTURE = fileURLToPath(new URL("../../../fixtures/acme-shop-88/", import.meta.url));
const HEAD = "20565a6b885a30e5b91e657bc94c42c4116a91f1";
const MAIN = "39dfeb9ce529a852fc0f95d6a67cea1dfc666851";
const TOKEN = "ghp_test_token_that_must_never_be_written";
const KEY = "gho_copilot_token_that_must_never_be_written";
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
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sift-triage-copilot-")));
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
  config = {
    ...defaultConfig(),
    agent: { provider: "copilot-sdk", model: null, effort: "medium" },
  };
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

function setup(rounds: FakeCopilotRound[]) {
  const sdk = fakeCopilot({ rounds });
  const provider = copilotSdkProvider({ token: KEY, sdk: sdk.sdk, env: { PATH: "/usr/bin:/bin" } });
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
  return { sdk, deps };
}

const request: TriageRequest = { owner: "acme", name: "shop", number: 88 };

const reads = {
  text: "Reading the pull request.",
  calls: [
    { name: "input", args: { file: "pr.json" } },
    { name: "annotate", args: {} },
    { name: "read", args: { path: "src/orders/totals.ts" } },
  ],
};
const submits = (triage: unknown) => ({ calls: [{ name: "submit", args: { triage } }] });
const done = { text: "Triaged: tier high." };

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

describe("a run through the Copilot SDK", () => {
  it("succeeds: the model reads through Sift's functions and submits, and Sift stores the triage", async () => {
    const { sdk, deps } = setup([{ turns: [reads, submits(goodTriage), done] }]);
    const outcome = await runTriage(deps, request);
    expect(outcome).toMatchObject({
      status: "succeeded",
      headSha: HEAD,
      repairRounds: 0,
      summary: { tier: "high", decisions: 6 },
      model: "fake-copilot-model",
    });
    if (outcome.status !== "succeeded") return;

    const run = runRow(outcome.runId);
    expect(run).toMatchObject({ status: "succeeded", provider: "copilot-sdk", error: null });
    // Three calls of a thousandth of a credit each.
    expect(run?.usage?.costUsd).toBeCloseTo(0.003 * USD_PER_AI_CREDIT, 12);
    expect(run?.usage).toMatchObject({
      turns: 3,
      raw: { callsWithoutCredits: 0, api: { requests: 3 } },
    });
    const stored = store.db.select().from(schema.triages).get();
    expect(JSON.parse(stored?.content ?? "{}")).toEqual(goodTriage);

    // The model was given the method and Sift's nine functions, and nothing of the machine.
    const session = sdk.sessions[0] ?? {};
    const tools = session.tools as { definitions: { name: string }[] };
    expect(tools.definitions.map((tool) => tool.name)).toEqual([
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
    const system = (session.systemMessage as { content: string }).content;
    expect(system).toContain("# Sift PR triage");
    expect(system).not.toContain(paths.dataDir);
    expect(sdk.prompts).toEqual([`Triage pull request acme/shop#88 at head commit ${HEAD}.`]);
    // The functions answered from the repository and the inputs.
    const answers = sdk.calls.map((call) => call.result).join("\n");
    expect(answers).toContain('"number": 88');
    expect(answers).toContain("FREE_SHIPPING_THRESHOLD_CENTS");
    expect(answers).toContain("OK: tier high");

    // Two runtimes: the check's before the run, and the run's own. The run's
    // working folder was its empty one, not the checkout.
    const runDir = join(paths.dataDir, "runs", String(outcome.runId));
    expect(sdk.clients).toHaveLength(2);
    const runtime = sdk.clients[1]?.runtime as { workingDirectory?: string };
    expect(runtime.workingDirectory).toBe(join(runDir, "state", "cwd"));
    // Each stopped, the run's when the run ended, and its folder gone with the checkout.
    expect(sdk.stopped).toBe(2);
    expect(readdirSync(runDir).sort()).toEqual(["input", "log", "out", "skill"]);
    expectNoSecretOnDisk();
  });

  it("repairs on the same session and client, and stops the runtime once", async () => {
    const { sdk, deps } = setup([
      { turns: [submits(brokenTriage), { text: "Submitted." }] },
      { turns: [submits(goodTriage), done] },
    ]);
    const outcome = await runTriage(deps, request);
    expect(outcome).toMatchObject({ status: "succeeded", repairRounds: 1 });
    // The check's runtime, then one for the whole run.
    expect(sdk.clients).toHaveLength(2);
    expect(sdk.sessions).toHaveLength(1);
    expect(sdk.prompts).toHaveLength(2);
    expect(sdk.prompts[1]).toMatch(/problem/);
    expect(sdk.stopped).toBe(2);
  });

  it("stops the runtime and removes its folder when the run fails", async () => {
    const { sdk, deps } = setup([
      { turns: [reads], error: { errorType: "query", message: "Something broke." } },
    ]);
    const outcome = await runTriage(deps, request);
    expect(outcome).toMatchObject({ status: "failed", failure: { kind: "agent-error" } });
    expect(sdk.stopped).toBe(sdk.clients.length);
    if (outcome.runId === null) return;
    const runDir = join(paths.dataDir, "runs", String(outcome.runId));
    expect(existsSync(join(runDir, "state"))).toBe(false);
    expectNoSecretOnDisk();
  });
});
