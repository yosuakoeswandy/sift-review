// The provider that runs Copilot through its SDK, against a stand-in for the
// SDK. No test here starts the runtime, reaches the network or holds a real
// token. Whether the real runtime honours the settings asserted here is what
// scripts/copilot-sdk/check.ts checks, in the image.

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import {
  COPILOT_SDK_VERSION,
  copilotCostUsd,
  copilotEffort,
  copilotSdkProvider,
  fakeCopilot,
  USD_PER_AI_CREDIT,
  type AgentEvent,
  type AgentTool,
  type FakeCopilotOptions,
  type SessionOptions,
} from "../src/index.ts";

const TOKEN = "gho_person_token";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sift-copilot-sdk-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A tool that records its calls and answers with what the test says. */
function tool(
  name: string,
  answer: (args: Record<string, unknown>) => { text: string; isError: boolean } = () => ({
    text: `${name} done`,
    isError: false,
  }),
): AgentTool & { calls: Record<string, unknown>[] } {
  const calls: Record<string, unknown>[] = [];
  return {
    name,
    description: `The ${name} tool.`,
    inputSchema: { type: "object", properties: {}, additionalProperties: true },
    calls,
    async call(args) {
      calls.push(args);
      return answer(args);
    },
  };
}

/** Sift's environment, with what must never reach the runtime. */
const SIFT_ENV = {
  PATH: "/usr/bin:/bin",
  LANG: "C.UTF-8",
  HOME: "/home/sift",
  HTTPS_PROXY: "http://proxy.internal:3128",
  ANTHROPIC_API_KEY: "sk-ant-secret",
  SIFT_GITHUB_APP_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----",
  SIFT_ENCRYPTION_KEY: "secret-encryption-key",
  GITHUB_TOKEN: "ghp_from_shell",
  GH_TOKEN: "gho_from_shell",
  COPILOT_GITHUB_TOKEN: "gho_from_env",
  COPILOT_API_URL: "https://elsewhere.example",
};

function setup(
  fakeOptions: FakeCopilotOptions,
  more: Partial<SessionOptions> = {},
  tools: AgentTool[] = [],
  providerOptions: { runToken?: () => Promise<string>; token?: string | null } = { token: TOKEN },
) {
  const fake = fakeCopilot(fakeOptions);
  const events: AgentEvent[] = [];
  const provider = copilotSdkProvider({ ...providerOptions, env: SIFT_ENV, sdk: fake.sdk });
  const options: SessionOptions = {
    cwd: join(dir, "checkout"),
    readDirs: [],
    writeFile: join(dir, "out.json"),
    commands: [],
    model: "claude-haiku-5.5",
    effort: "medium",
    logDir: join(dir, "log"),
    stateDir: join(dir, "state"),
    tools,
    system: ["The method.", "This run."],
    onEvent: (event) => events.push(event),
    ...more,
  };
  return { fake, events, provider, options, session: provider.session(options) };
}

describe("the Copilot SDK provider", () => {
  it("is an untested provider of functions, apart from the Copilot CLI provider", () => {
    const { provider } = setup({ rounds: [{}] });
    expect(provider).toMatchObject({
      name: "copilot-sdk",
      label: "GitHub Copilot SDK",
      toolMode: "functions",
      tested: false,
      credential: "login",
      defaultModel: "claude-haiku-5.5",
    });
    const organization = copilotSdkProvider({ runToken: () => Promise.resolve("ghs_x") });
    expect(organization.credential).toBe("organization");
  });

  it("pins the SDK to the exact version the provider was checked with", () => {
    expect(packageJson.dependencies["@microsoft/copilot-sdk"]).toBe(COPILOT_SDK_VERSION);
  });

  it("sets every condition the runtime's tool filter rests on", async () => {
    const read = tool("read");
    const { fake, session, options } = setup({ rounds: [{ turns: [{ text: "Done." }] }] }, {}, [
      read,
      tool("submit"),
    ]);
    await session.send("Triage it.");
    await session.close?.();

    const state = options.stateDir ?? "";
    expect(fake.clients).toHaveLength(1);
    const client = fake.clients[0] ?? {};
    expect(client).toMatchObject({
      // Condition 1: empty mode.
      mode: "empty",
      github: { useLoggedInUser: false, token: TOKEN },
    });
    const runtime = (client.runtime ?? {}) as Record<string, unknown>;
    expect(runtime).toMatchObject({
      // Condition 4: a child process of its own.
      kind: "spawned-stdio",
      // Condition 8: the runtime's home in the run's folder.
      baseDirectory: join(state, "copilot"),
      // Condition 6: an empty working folder, not the checkout.
      workingDirectory: join(state, "cwd"),
    });
    // Condition 5: an explicit environment, with nothing of Sift's secrets.
    expect(runtime.env).toEqual({
      PATH: "/usr/bin:/bin",
      LANG: "C.UTF-8",
      HTTPS_PROXY: "http://proxy.internal:3128",
      HOME: join(state, "home"),
      TMPDIR: join(state, "tmp"),
      GIT_CEILING_DIRECTORIES: state,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    });
    expect(runtime.workingDirectory).not.toBe(options.cwd);

    const config = fake.sessions[0] ?? {};
    expect(config).toMatchObject({
      model: "claude-haiku-5.5",
      // Condition 2: only Sift's functions.
      tools: { availableTools: ["custom:*"] },
      // Condition 3: the GitHub MCP server off.
      mcp: { disabledServers: ["github-mcp-server"] },
      workingDirectory: join(state, "cwd"),
      systemMessage: { mode: "replace", content: "The method.\n\nThis run." },
    });
    const definitions = (config.tools as { definitions: { name: string; defer: string }[] })
      .definitions;
    expect(definitions.map((one) => [one.name, one.defer])).toEqual([
      ["read", "never"],
      ["submit", "never"],
    ]);
    // Copilot's own models, with no endpoint of one's own, at the effort asked for.
    expect(config.inference).toEqual({ reasoningEffort: "medium" });
    expect(config.github).toBeUndefined();
    const ask = (config.permissions as { onRequest: () => unknown }).onRequest;
    expect(ask()).toEqual({ kind: "reject" });
    // The folders it gets exist.
    for (const folder of ["copilot", "home", "tmp", "cwd"]) {
      expect(existsSync(join(state, folder)), folder).toBe(true);
    }
    // Condition 7: the working folder is an empty repository of its own.
    expect(readdirSync(join(state, "cwd"))).toEqual([".git"]);
    expect(readFileSync(join(state, "cwd", ".git", "HEAD"), "utf8")).toBe("ref: refs/heads/main\n");
  });

  describe("effort", () => {
    const effortOf = (config: Record<string, unknown> | undefined) =>
      (config?.inference as { reasoningEffort?: string } | undefined)?.reasoningEffort;

    it("gives the model the effort asked for, when the runtime lists it for the model", async () => {
      const { fake, session } = setup(
        { rounds: [{ turns: [{ text: "Done." }] }] },
        {
          effort: "high",
        },
      );
      const result = await session.send("Triage it.");
      await session.close?.();
      expect(effortOf(fake.sessions[0])).toBe("high");
      expect(result.effort).toBe("high");
    });

    const cases: [string, Partial<FakeCopilotOptions>, Partial<SessionOptions>][] = [
      ["auto names no model yet", {}, { model: "auto" }],
      ["the model takes no effort", { models: [{ id: "claude-haiku-5.5" }] }, {}],
      [
        "the model does not take this level",
        { models: [{ id: "claude-haiku-5.5", supportedReasoningEfforts: ["low"] }] },
        {},
      ],
      ["the runtime could not list its models", { models: { fails: "no models" } }, {}],
    ];
    for (const [why, fakeOptions, more] of cases) {
      it(`leaves the effort to the model when ${why}, and the run goes on`, async () => {
        const { fake, session } = setup(
          { rounds: [{ turns: [{ text: "Done." }] }], ...fakeOptions },
          more,
        );
        const result = await session.send("Triage it.");
        await session.close?.();
        expect(result.failure).toBeNull();
        expect(effortOf(fake.sessions[0])).toBeUndefined();
        expect(fake.sessions[0]?.inference).toBeUndefined();
        expect(result.effort).toBeNull();
      });
    }
  });

  it("runs the model's calls through Sift's functions, and the runtime refuses any other tool", async () => {
    const read = tool("read", (args) => ({
      text: `content of ${String(args.path)}`,
      isError: false,
    }));
    const refusing = tool("search", () => ({ text: "No such folder.", isError: true }));
    const { fake, session, events } = setup(
      {
        rounds: [
          {
            turns: [
              {
                calls: [
                  { name: "read", args: { path: "src/a.ts" } },
                  { name: "bash", args: { command: "cat /etc/passwd" } },
                  { name: "search", args: { pattern: "x", path: "../.." } },
                ],
              },
              { text: "Submitted." },
            ],
          },
        ],
      },
      {},
      [read, refusing],
    );
    const result = await session.send("Triage it.");
    expect(result.failure).toBeNull();
    expect(result.text).toBe("Submitted.");
    expect(read.calls).toEqual([{ path: "src/a.ts" }]);
    expect(fake.calls.map(({ name, success }) => ({ name, success }))).toEqual([
      { name: "read", success: true },
      { name: "bash", success: false },
      { name: "search", success: false },
    ]);
    // A refusal of Sift's goes back to the model as a failed call, with its words.
    expect(fake.calls[2]?.result).toBe("No such folder.");
    expect(events.filter((event) => event.type !== "other")).toEqual([
      { type: "started", model: "claude-haiku-5.5", sessionId: "fake-session-1" },
      { type: "tool", name: "read", input: "src/a.ts" },
      { type: "tool", name: "bash", input: '{"command":"cat /etc/passwd"}' },
      { type: "tool", name: "search", input: "../.." },
      { type: "text", text: "Submitted." },
    ]);
  });

  it("continues the same session for a second round, on the same client, and stops it once", async () => {
    const { fake, session, options } = setup({
      rounds: [{ turns: [{ text: "First." }] }, { turns: [{ text: "Repaired." }] }],
    });
    expect((await session.send("Triage it.")).text).toBe("First.");
    expect((await session.send("Fix these problems.")).text).toBe("Repaired.");
    expect(fake.clients).toHaveLength(1);
    expect(fake.sessions).toHaveLength(1);
    expect(fake.prompts).toEqual(["Triage it.", "Fix these problems."]);
    expect(fake.stopped).toBe(0);
    await session.close?.();
    expect(fake.disconnected).toBe(1);
    expect(fake.stopped).toBe(1);
    // Every event of each round is in its own log file.
    const round0 = readFileSync(join(options.logDir, "round-0.jsonl"), "utf8");
    const round1 = readFileSync(join(options.logDir, "round-1.jsonl"), "utf8");
    expect(round0).toContain('"First."');
    expect(round1).toContain('"Repaired."');
    expect(round1).not.toContain('"First."');
  });

  it("makes one token for the run, with the run's own client, and none for the check", async () => {
    let made = 0;
    const runToken = () => Promise.resolve(`ghs_run_${++made}`);
    const { fake, session, provider } = setup(
      { rounds: [{ turns: [{ text: "Done." }] }] },
      {},
      [],
      { runToken },
    );
    await session.send("Triage it.");
    await session.send("Again.");
    expect(made).toBe(1);
    expect(fake.clients[0]?.github).toEqual({ useLoggedInUser: false, token: "ghs_run_1" });

    expect(await provider.check()).toEqual({
      ok: true,
      version: `Copilot SDK ${COPILOT_SDK_VERSION}, runtime 1.0.125`,
      account: "Each repository's organization, through Sift's GitHub App",
    });
    expect(made).toBe(1);
    expect(fake.clients[1]?.github).toEqual({ useLoggedInUser: false });
    expect(fake.quotaAsked).toBe(0);
  });

  it("says when Sift's App could not make a token, before starting anything", async () => {
    const { fake, session } = setup({ rounds: [{}] }, {}, [], {
      runToken: () => Promise.reject(new Error("Sift's GitHub App is not installed on acme/shop.")),
    });
    const result = await session.send("Triage it.");
    expect(result.failure).toMatchObject({
      kind: "github",
      message: expect.stringMatching(/not installed on acme\/shop/),
    });
    expect(fake.clients).toEqual([]);
  });

  it("counts the cost from the AI credits each call reported", async () => {
    const { session } = setup({
      rounds: [
        {
          turns: [
            { usage: { nanoAiu: 400_000_000, inputTokens: 1000, outputTokens: 50, cost: 1 } },
            {
              usage: { nanoAiu: 600_000_000, inputTokens: 2000, outputTokens: 70, model: "gpt-x" },
              text: "Done.",
            },
          ],
        },
      ],
    });
    const result = await session.send("Triage it.");
    expect(result.usage?.costUsd).toBeCloseTo(1 * USD_PER_AI_CREDIT, 12);
    expect(result.usage).toMatchObject({
      turns: 2,
      inputTokens: 3000,
      outputTokens: 120,
      raw: { aiCredits: 1, callsWithoutCredits: 0, premiumRequests: 2 },
    });
    expect(result.apiUsage).toMatchObject({ requests: 2, inputTokens: 3000, outputTokens: 120 });
    expect(result.model).toBe("gpt-x");
  });

  it("leaves the cost unknown, and says how many calls, when a call reported no credits or only part", async () => {
    for (const usage of [{ nanoAiu: null }, { nanoAiu: 5_000, status: "partial" }]) {
      const { session } = setup({
        rounds: [{ turns: [{ usage: { nanoAiu: 1_000_000 } }, { usage, text: "Done." }] }],
      });
      const result = await session.send("Triage it.");
      expect(result.usage?.costUsd, JSON.stringify(usage)).toBeNull();
      expect(result.usage?.raw).toMatchObject({ callsWithoutCredits: 1 });
    }
    expect(copilotCostUsd({ nanoAiu: 0, callsWithoutCredits: 0 })).toBe(0);
  });

  it("stops a round at the time limit, and the session can be closed after", async () => {
    const controller = new AbortController();
    const { fake, session } = setup(
      { rounds: [{ turns: [{ usage: { nanoAiu: 2_000_000 } }], hang: true }] },
      { signal: controller.signal },
    );
    const pending = session.send("Triage it.");
    setTimeout(() => controller.abort("time-limit"), 20);
    const result = await pending;
    expect(result.failure?.kind).toBe("time-limit");
    expect(fake.aborted).toBe(1);
    // What the finished call cost is still reported.
    expect(result.usage?.costUsd).toBeCloseTo(0.002 * USD_PER_AI_CREDIT, 12);
    await session.close?.();
    expect(fake.stopped).toBe(1);
  });

  it("stops a run whose runtime never lists its models", async () => {
    const controller = new AbortController();
    const { session } = setup(
      { rounds: [{ turns: [{ text: "Done." }] }], models: { hangs: true } },
      { signal: controller.signal },
    );
    const pending = session.send("Triage it.");
    setTimeout(() => controller.abort("time-limit"), 20);
    const result = await pending;
    expect(result.failure?.kind).toBe("time-limit");
    await session.close?.();
  });

  it("goes on without an effort when the runtime takes too long to list its models", async () => {
    const hanging = { listModels: () => new Promise<never>(() => undefined) };
    const signal = new AbortController().signal;
    expect(await copilotEffort(hanging, "claude-haiku-5.5", "medium", signal, 20)).toBeNull();
  });

  it("does not start when the run was stopped before it", async () => {
    const controller = new AbortController();
    controller.abort("stopped");
    const { fake, session } = setup({ rounds: [{}] }, { signal: controller.signal });
    expect((await session.send("Triage it.")).failure?.kind).toBe("stopped");
    expect(fake.clients).toEqual([]);
  });

  describe("reads the runtime's errors", () => {
    const failureFor = async (
      round: FakeCopilotOptions["rounds"][number],
      more: Partial<FakeCopilotOptions> = {},
      providerOptions?: Parameters<typeof setup>[3],
    ) => {
      const { session } = setup({ rounds: [round], ...more }, {}, [], providerOptions);
      return (await session.send("Triage it.")).failure;
    };

    it("a refused token, whose 401 is only in the text", async () => {
      const error = {
        errorType: "query",
        message:
          'Execution failed: model resolution leaf failed: GenericFailure, {"kind":"http","status":401,"body":"unauthorized: token authentication failed"}',
      };
      expect(await failureFor({ error })).toMatchObject({
        kind: "not-signed-in",
        message: expect.stringMatching(/COPILOT_GITHUB_TOKEN/),
      });
      expect(
        await failureFor({ error }, {}, { runToken: () => Promise.resolve("ghs_x") }),
      ).toMatchObject({
        kind: "github",
        message: expect.stringMatching(/Copilot Requests: read/),
      });
    });

    it("a refused token, by the error's type", async () => {
      const error = {
        errorType: "authentication",
        message: "No account.",
        errorCode: "no_account",
      };
      expect(await failureFor({ error })).toMatchObject({
        kind: "not-signed-in",
        toolMessage: "No account.",
      });
      expect(
        await failureFor(
          { error: { errorType: "authorization", message: "Forbidden by policy." } },
          {},
          { runToken: () => Promise.resolve("ghs_x") },
        ),
      ).toMatchObject({ kind: "github", toolMessage: "Forbidden by policy." });
    });

    it("a usage limit, with when it resets from the quota", async () => {
      const failure = await failureFor(
        { error: { errorType: "quota", message: "quota_exceeded" } },
        {
          quota: {
            quotaSnapshots: {
              chat: { remainingPercentage: 40, resetDate: "2027-02-01T00:00:00Z" },
              premium_interactions: { remainingPercentage: 0, resetDate: "2027-01-01T00:00:00Z" },
            },
          },
        },
      );
      expect(failure).toMatchObject({ kind: "usage-limit", resetsAt: "2027-01-01T00:00:00.000Z" });
      const limited = await failureFor(
        { error: { errorType: "rate_limit", message: "429 rate limited", statusCode: 429 } },
        { quota: { fails: "no" } },
      );
      expect(limited).toMatchObject({ kind: "usage-limit" });
      expect(limited?.resetsAt).toBeUndefined();
    });

    it("an unknown model", async () => {
      expect(
        await failureFor({
          error: {
            errorType: "query",
            message: "Resource not found (HTTP 404).",
            statusCode: 404,
            providerErrorCode: "model_not_found",
          },
        }),
      ).toMatchObject({ kind: "unknown-model" });
    });

    it("anything else, with the runtime's own words", async () => {
      expect(
        await failureFor({ error: { errorType: "query", message: "Something broke." } }),
      ).toEqual({
        kind: "agent-error",
        message: "The Copilot runtime reported an error.",
        toolMessage: "Something broke.",
      });
      expect(await failureFor({ sendFails: "The connection closed." })).toMatchObject({
        kind: "agent-error",
        toolMessage: "The connection closed.",
      });
    });
  });

  describe("the check before a run", () => {
    it("asks Copilot for the token's quota: a real call that costs nothing", async () => {
      const { fake, provider } = setup({ rounds: [{}] });
      expect(await provider.check()).toEqual({
        ok: true,
        version: `Copilot SDK ${COPILOT_SDK_VERSION}, runtime 1.0.125`,
        account: "Token in COPILOT_GITHUB_TOKEN",
      });
      expect(fake.quotaAsked).toBe(1);
      expect(fake.stopped).toBe(1);
      // In a folder of its own, not the person's ~/.copilot.
      const base = String((fake.clients[0]?.runtime as { baseDirectory?: string }).baseDirectory);
      expect(base).toMatch(/sift-copilot-check-/);
      expect(existsSync(base)).toBe(false);
    });

    it("says a refused token is not signed in", async () => {
      const { provider } = setup({ rounds: [{}], quota: { fails: "401 Unauthorized" } });
      expect(await provider.check()).toMatchObject({
        ok: false,
        failure: { kind: "not-signed-in", toolMessage: "401 Unauthorized" },
      });
    });

    it("says how to set a token when there is none, and starts nothing", async () => {
      const { fake, provider, session } = setup({ rounds: [{}] }, {}, [], { token: null });
      expect(await provider.check()).toMatchObject({
        ok: false,
        failure: { kind: "not-signed-in", message: expect.stringMatching(/^COPILOT_GITHUB_TOKEN/) },
      });
      expect((await session.send("Triage it.")).failure?.kind).toBe("not-signed-in");
      expect(fake.clients).toEqual([]);
    });

    it("says when the runtime does not start", async () => {
      const { provider } = setup({ rounds: [{}], startFails: "spawn ENOENT" });
      expect(await provider.check()).toMatchObject({
        ok: false,
        failure: { kind: "not-installed", toolMessage: "spawn ENOENT" },
      });
    });
  });
});
