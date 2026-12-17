// The provider that calls the Anthropic API from inside Sift, against a
// stand-in for the API passed to the SDK as its `fetch`. No test here reaches
// the network or holds a real key.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  claudeApiProvider,
  fakeAnthropic,
  MODEL_PRICES,
  requestCost,
  type AgentEvent,
  type AgentTool,
  type FakeStep,
  type SessionOptions,
} from "../src/index.ts";

const KEY = "sk-ant-test-key";
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sift-claude-api-"));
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

function setup(steps: FakeStep[], more: Partial<SessionOptions> = {}, tools: AgentTool[] = []) {
  const api = fakeAnthropic({ steps });
  const events: AgentEvent[] = [];
  const provider = claudeApiProvider({
    credential: { kind: "api-key", key: KEY },
    fetch: api.fetch,
    maxRetries: 0,
  });
  const options: SessionOptions = {
    cwd: dir,
    readDirs: [],
    writeFile: join(dir, "out.json"),
    commands: [],
    model: "claude-haiku-5-5",
    effort: "medium",
    logDir: join(dir, "log"),
    tools,
    system: ["The method.", "This run."],
    onEvent: (event) => events.push(event),
    ...more,
  };
  return { api, events, provider, options, session: provider.session(options) };
}

describe("the Claude API provider", () => {
  it("is a provider of functions paid for by a key", () => {
    const { provider } = setup([{}]);
    expect(provider.name).toBe("claude-api");
    expect(provider.toolMode).toBe("functions");
    expect(provider.credential).toBe("api-key");
  });

  it("runs the loop until the model stops, calling Sift's tools in between", async () => {
    const read = tool("read", (args) => ({
      text: `content of ${String(args.path)}`,
      isError: false,
    }));
    const submit = tool("submit");
    const { api, events, session } = setup(
      [
        { text: "Reading.", calls: [{ name: "read", input: { path: "a.ts" } }] },
        { calls: [{ name: "submit", input: { triage: { a: 1 } } }] },
        { text: "Done: tier low." },
      ],
      {},
      [read, submit],
    );
    const result = await session.send("Triage it.");

    expect(result.failure).toBeNull();
    expect(result.text).toBe("Done: tier low.");
    expect(result.model).toBe("claude-haiku-5-5");
    expect(read.calls).toEqual([{ path: "a.ts" }]);
    expect(submit.calls).toEqual([{ triage: { a: 1 } }]);
    expect(events).toEqual([
      { type: "started", model: "claude-haiku-5-5", sessionId: session.id },
      { type: "text", text: "Reading." },
      { type: "tool", name: "read", input: "a.ts" },
      { type: "tool", name: "submit", input: '{"triage":{"a":1}}' },
      { type: "text", text: "Done: tier low." },
    ]);

    const requests = api.messages();
    expect(requests).toHaveLength(3);
    const first = requests[0]?.body;
    // The key goes to the API and nowhere else; the whole history goes with each request.
    expect(requests[0]?.headers.authorization ?? requests[0]?.headers["x-api-key"]).toContain(KEY);
    expect(first?.model).toBe("claude-haiku-5-5");
    expect(first?.stream).toBe(true);
    expect(first?.thread).toBeUndefined();
    expect(first?.system).toEqual([
      { type: "text", text: "The method.", cache_control: { type: "ephemeral" } },
      { type: "text", text: "This run." },
    ]);
    expect(first?.cache_control).toEqual({ type: "ephemeral" });
    expect(first?.output_config).toEqual({ effort: "medium" });
    expect((first?.tools as { name: string }[]).map((t) => t.name)).toEqual(["read", "submit"]);
    expect(first?.messages).toEqual([{ role: "user", content: "Triage it." }]);
    // The second request carries the first answer and the tool's result.
    const second = requests[1]?.body?.messages as { role: string; content: unknown }[];
    expect(second.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(JSON.stringify(second[2])).toContain("content of a.ts");
  });

  it("asks for the effort it is given in every request, and reports it", async () => {
    const { api, session } = setup(
      [{ calls: [{ name: "read", input: { path: "a.ts" } }] }, { text: "Done." }],
      { effort: "low" },
      [tool("read")],
    );
    const result = await session.send("Triage it.");
    expect(result.effort).toBe("low");
    const bodies = api.messages().map((request) => request.body);
    expect(bodies).toHaveLength(2);
    for (const body of bodies) expect(body?.output_config).toEqual({ effort: "low" });
  });

  it("gives the model a tool's refusal as an error it can read", async () => {
    const read = tool("read", () => ({
      text: 'path "../x" is outside the checkout.',
      isError: true,
    }));
    const { api, session } = setup(
      [{ calls: [{ name: "read", input: { path: "../x" } }] }, { text: "Stopped." }],
      {},
      [read],
    );
    const result = await session.send("Go.");
    expect(result.failure).toBeNull();
    const sent = api.messages()[1]?.body?.messages as { content: unknown }[];
    expect(sent[2]?.content).toEqual([
      expect.objectContaining({
        type: "tool_result",
        is_error: true,
        content: 'path "../x" is outside the checkout.',
      }),
    ]);
  });

  it("answers a call of a tool it does not have without running anything", async () => {
    const read = tool("read");
    const { api, session } = setup(
      [{ calls: [{ name: "bash", input: { command: "cat /etc/passwd" } }] }, { text: "No." }],
      {},
      [read],
    );
    const result = await session.send("Go.");
    expect(result.failure).toBeNull();
    expect(read.calls).toEqual([]);
    const sent = api.messages()[1]?.body?.messages as { content: unknown }[];
    expect(JSON.stringify(sent[2])).toContain('"is_error":true');
  });

  it("continues the same conversation when a second prompt is sent", async () => {
    const { api, session } = setup([{ text: "First." }, { text: "Second." }]);
    await session.send("One.");
    const result = await session.send("Two.");
    expect(result.text).toBe("Second.");
    const sent = api.messages()[1]?.body?.messages as { role: string; content: unknown }[];
    expect(sent.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(sent[0]?.content).toBe("One.");
    expect(sent[2]?.content).toBe("Two.");
  });

  it("writes the conversation to the run's log as it happens, one file per round", async () => {
    const read = tool("read");
    const { session, options } = setup(
      [{ calls: [{ name: "read", input: { path: "a" } }] }, { text: "Done." }, { text: "Again." }],
      {},
      [read],
    );
    await session.send("One.");
    await session.send("Two.");
    const lines = (file: string) =>
      readFileSync(join(options.logDir, file), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { type: string });
    expect(lines("round-0.jsonl").map((l) => l.type)).toEqual([
      "started",
      "assistant",
      "tool_results",
      "assistant",
      "result",
    ]);
    expect(lines("round-1.jsonl").map((l) => l.type)).toEqual(["started", "assistant", "result"]);
    expect(readFileSync(join(options.logDir, "round-0.jsonl"), "utf8")).not.toContain(KEY);
  });
});

describe("what a run costs", () => {
  it("is the API's token counts at list prices, cache reads and writes included", async () => {
    const read = tool("read");
    const { session } = setup(
      [
        {
          calls: [{ name: "read", input: {} }],
          usage: { input: 12, cacheWrite: 30_000, cacheRead: 0, output: 400 },
        },
        { text: "Done.", usage: { input: 8, cacheWrite: 2_000, cacheRead: 30_000, output: 1_500 } },
      ],
      {},
      [read],
    );
    const { usage, apiUsage } = await session.send("Go.");
    // Haiku 5.5, short prompts: $0.10 in, $0.125 cache write, $0.01 cache read, $0.50 out per million.
    const expected =
      (12 * 0.1 + 30_000 * 0.125 + 400 * 0.5) / 1e6 +
      (8 * 0.1 + 2_000 * 0.125 + 30_000 * 0.01 + 1_500 * 0.5) / 1e6;
    expect(usage?.costUsd).toBeCloseTo(expected, 12);
    expect(usage).toMatchObject({
      turns: 2,
      inputTokens: 20,
      outputTokens: 1_900,
      cacheReadTokens: 30_000,
      cacheWriteTokens: 32_000,
    });
    expect(apiUsage).toEqual({
      requests: 2,
      inputTokens: 20,
      outputTokens: 1_900,
      cacheReadTokens: 30_000,
      cacheWriteTokens: 32_000,
    });
  });

  it("prices a request over the model's long-prompt threshold at the higher prices", async () => {
    const { session } = setup([
      { text: "Done.", usage: { input: 1_000, cacheWrite: 0, cacheRead: 100_000, output: 1_000 } },
    ]);
    const { usage } = await session.send("Go.");
    expect(usage?.costUsd).toBeCloseTo((1_000 * 0.5 + 100_000 * 0.05 + 1_000 * 2.5) / 1e6, 12);
    expect(usage?.raw).toMatchObject({ longPromptRequests: 1 });
  });

  it("adds up over the rounds of a session", async () => {
    const { session } = setup([{ text: "One." }, { text: "Two." }]);
    const first = await session.send("One.");
    const second = await session.send("Two.");
    expect(first.usage?.turns).toBe(1);
    expect(second.usage?.turns).toBe(2);
    expect(second.usage?.costUsd).toBeCloseTo((first.usage?.costUsd ?? 0) * 2, 12);
    expect(second.apiUsage?.requests).toBe(1);
  });

  it("refuses a model it has no price for, before any request", async () => {
    const { api, session } = setup([{ text: "Done." }], { model: "claude-future-9" });
    const result = await session.send("Go.");
    expect(result.failure?.kind).toBe("unknown-model");
    expect(result.failure?.toolMessage).toContain("no price for claude-future-9");
    expect(result.usage?.costUsd).toBe(0);
    expect(api.messages()).toHaveLength(0);
  });

  it("has every price of a model, and a request without tokens costs nothing", () => {
    for (const [model, prices] of Object.entries(MODEL_PRICES)) {
      for (const rates of [prices, ...(prices.longPrompt ? [prices.longPrompt] : [])]) {
        for (const kind of [
          "input",
          "cacheWrite5m",
          "cacheWrite1h",
          "cacheRead",
          "output",
        ] as const) {
          expect(rates[kind], `${model} ${kind}`).toBeGreaterThan(0);
        }
        // What the API's pricing page says of every model: writes cost more than input, reads less.
        expect(rates.cacheWrite5m).toBeCloseTo(rates.input * 1.25, 12);
        expect(rates.cacheWrite1h).toBeCloseTo(rates.input * 2, 12);
        expect(rates.cacheRead).toBeLessThan(rates.input);
      }
      expect(
        requestCost(prices, {
          input: 0,
          cacheWrite5m: 0,
          cacheWrite1h: 0,
          cacheRead: 0,
          output: 0,
        }),
      ).toBe(0);
    }
  });
});

describe("how a round ends without a result", () => {
  it("reads a refusal as an error with a sentence, and runs no tool of that answer", async () => {
    const read = tool("read");
    const { session } = setup(
      [
        {
          calls: [{ name: "read", input: {} }],
          stop: "refusal",
          refusal: { category: "cyber", explanation: "This looked like exploit development." },
        },
      ],
      {},
      [read],
    );
    const result = await session.send("Go.");
    expect(result.failure).toMatchObject({
      kind: "agent-error",
      toolMessage: "This looked like exploit development.",
    });
    expect(result.failure?.message).toContain("declined");
    expect(result.failure?.message).toContain("cyber");
    expect(result.text).toBeNull();
    expect(read.calls).toEqual([]);
    // What the request cost is still counted.
    expect(result.usage?.turns).toBe(1);
  });

  it("does not run a tool whose input was cut off at the output limit", async () => {
    const submit = tool("submit");
    const { session } = setup(
      [{ calls: [{ name: "submit", input: { triage: {} } }], stop: "max_tokens" }],
      {},
      [submit],
    );
    const result = await session.send("Go.");
    expect(result.failure?.kind).toBe("agent-error");
    expect(result.failure?.message).toContain("cut off");
    expect(submit.calls).toEqual([]);
  });

  it.each([
    [401, "authentication_error", "api-key", "refused"],
    [402, "billing_error", "api-key", "out of credit"],
    [403, "permission_error", "api-key", "may not use"],
    [404, "not_found_error", "unknown-model", "does not know this model"],
    [400, "invalid_request_error", "agent-error", "refused a request"],
    [529, "overloaded_error", "agent-error", "overloaded"],
  ])("reads a %i %s as %s", async (status, type, kind, words) => {
    const { session } = setup([{ error: { status, type, message: "The API's own words." } }]);
    const result = await session.send("Go.");
    expect(result.failure?.kind).toBe(kind);
    expect(result.failure?.message).toContain(words);
    expect(result.failure?.toolMessage).toBe("The API's own words.");
    expect(result.failure?.message).not.toContain(KEY);
  });

  it("reads a 429 as a limit that passes, with the time the API names", async () => {
    const { session } = setup([
      { error: { status: 429, type: "rate_limit_error", headers: { "retry-after": "90" } } },
    ]);
    const before = Date.now();
    const result = await session.send("Go.");
    expect(result.failure?.kind).toBe("usage-limit");
    const resets = Date.parse(result.failure?.resetsAt ?? "");
    expect(resets).toBeGreaterThanOrEqual(before + 90_000);
    expect(resets).toBeLessThan(Date.now() + 91_000);
  });

  it("takes the reset time of the exhausted limit when the API names no wait", async () => {
    const { session } = setup([
      {
        error: {
          status: 429,
          type: "rate_limit_error",
          headers: {
            "anthropic-ratelimit-input-tokens-remaining": "0",
            "anthropic-ratelimit-input-tokens-reset": "2030-01-02T03:04:05Z",
            "anthropic-ratelimit-requests-remaining": "40",
            "anthropic-ratelimit-requests-reset": "2031-01-01T00:00:00Z",
          },
        },
      },
    ]);
    const result = await session.send("Go.");
    expect(result.failure).toMatchObject({
      kind: "usage-limit",
      resetsAt: "2030-01-02T03:04:05.000Z",
    });
  });

  it("reads a 429 without any time as a limit that passes", async () => {
    const { session } = setup([{ error: { status: 429, type: "rate_limit_error" } }]);
    const result = await session.send("Go.");
    expect(result.failure?.kind).toBe("usage-limit");
    expect(result.failure?.resetsAt).toBeUndefined();
  });

  it("reports the time limit and a stop from outside, and ends the request", async () => {
    for (const reason of ["time-limit", "stopped"] as const) {
      const controller = new AbortController();
      const { session } = setup([{ hang: true }], { signal: controller.signal });
      const sent = session.send("Go.");
      setTimeout(() => controller.abort(reason), 20);
      const result = await sent;
      expect(result.failure?.kind).toBe(reason);
    }
  });

  it("ends a hanging request when it is stopped after a garbage collection", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const controller = new AbortController();
    const { session } = setup([{ hang: true }], { signal: controller.signal });
    const sent = session.send("Go.");
    for (let i = 0; i < 5; i++) {
      gc();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    controller.abort("time-limit");
    const result = await sent;
    expect(result.failure?.kind).toBe("time-limit");
  }, 5_000);

  it("stops between a tool call and the next request", async () => {
    const controller = new AbortController();
    const read = tool("read", () => {
      controller.abort("stopped");
      return { text: "late", isError: false };
    });
    const { api, session } = setup(
      [{ calls: [{ name: "read", input: {} }] }, { text: "Never." }],
      { signal: controller.signal },
      [read],
    );
    const result = await session.send("Go.");
    expect(result.failure?.kind).toBe("stopped");
    expect(api.messages()).toHaveLength(1);
  });

  it("does not start when it was stopped already", async () => {
    const controller = new AbortController();
    controller.abort("stopped");
    const { api, session } = setup([{ text: "Never." }], { signal: controller.signal });
    expect((await session.send("Go.")).failure?.kind).toBe("stopped");
    expect(api.messages()).toHaveLength(0);
  });

  it("asks again for a turn whose connection dropped, and gives up after three", async () => {
    const once = setup([{ drop: true }, { text: "Done." }]);
    expect((await once.session.send("Go.")).text).toBe("Done.");
    expect(once.api.messages()).toHaveLength(2);

    const always = setup([{ drop: true }]);
    const result = await always.session.send("Go.");
    expect(result.failure?.kind).toBe("agent-error");
    expect(result.failure?.message).toContain("could not reach");
    expect(always.api.messages()).toHaveLength(3);
  });

  it("asks again for a turn whose tool input could not be read", async () => {
    const submit = tool("submit");
    const { api, session } = setup(
      [
        { calls: [{ name: "submit", input: {}, rawInput: '{"triage": {"a": ' }] },
        { calls: [{ name: "submit", input: { triage: { a: 1 } } }] },
        { text: "Done." },
      ],
      {},
      [submit],
    );
    const result = await session.send("Go.");
    expect(result.failure).toBeNull();
    // Whatever the SDK made of the broken input, the tool saw only the whole one, or both.
    expect(submit.calls.at(-1)).toEqual({ triage: { a: 1 } });
    expect(api.messages().length).toBeGreaterThanOrEqual(3);
  });
});

describe("the key and the check", () => {
  it("checks the key with a request that costs nothing", async () => {
    const { api, provider } = setup([{}]);
    await expect(provider.check()).resolves.toMatchObject({ ok: true, account: "API key" });
    expect(api.requests).toHaveLength(1);
    expect(api.requests[0]?.path).toBe("/v1/models?limit=1");
    expect(api.requests[0]?.headers["x-api-key"]).toBe(KEY);
  });

  it("says when the API refuses the key", async () => {
    const api = fakeAnthropic({ steps: [{}], models: { status: 401 } });
    const provider = claudeApiProvider({
      credential: { kind: "api-key", key: KEY },
      fetch: api.fetch,
    });
    const check = await provider.check();
    expect(check.ok).toBe(false);
    expect(check.ok ? null : check.failure.kind).toBe("api-key");
  });

  it("says how to set a key when there is none, and sends nothing", async () => {
    const api = fakeAnthropic({ steps: [{ text: "Never." }] });
    const provider = claudeApiProvider({ credential: null, fetch: api.fetch });
    const check = await provider.check();
    expect(check.ok ? null : check.failure).toMatchObject({ kind: "api-key" });
    expect(check.ok ? "" : check.failure.message).toContain("ANTHROPIC_API_KEY is not set");
    const session = provider.session({
      cwd: dir,
      readDirs: [],
      writeFile: join(dir, "out.json"),
      commands: [],
      model: "claude-haiku-5-5",
      effort: "medium",
      logDir: join(dir, "log"),
    });
    expect((await session.send("Go.")).failure?.kind).toBe("api-key");
    expect(api.requests).toHaveLength(0);
  });
});

describe("a long conversation", () => {
  it("is summarized by the API once it passes the limit, and goes on from the summary", async () => {
    const read = tool("read");
    const api = fakeAnthropic({
      steps: [
        { calls: [{ name: "read", input: {} }], usage: { input: 900, output: 200 } },
        { summary: "What was found so far.", usage: { input: 1_100, output: 50 } },
        { text: "Done." },
      ],
    });
    const provider = claudeApiProvider({
      credential: { kind: "api-key", key: KEY },
      fetch: api.fetch,
      maxRetries: 0,
      compactAboveTokens: 1_000,
    });
    const session = provider.session({
      cwd: dir,
      readDirs: [],
      writeFile: join(dir, "out.json"),
      commands: [],
      model: "claude-opus-5-5",
      effort: "medium",
      logDir: join(dir, "log"),
      tools: [read],
      system: ["The method.", "This run."],
    });
    const result = await session.send("Go.");
    expect(result.failure).toBeNull();
    expect(result.text).toBe("Done.");

    const [first, summary, last] = api.messages().map((r) => r.body);
    expect(first?.compaction).toBeUndefined();
    // The request for the summary carries the whole conversation, the tool's result included.
    expect(summary?.compaction).toMatchObject({ type: "summarize" });
    expect(String((summary?.compaction as { instructions: string }).instructions)).toContain(
      "Do not call any tool",
    );
    expect((summary?.messages as unknown[]).length).toBe(3);
    // After it, the summary stands where the conversation was; the method is still the system prompt.
    const after = last?.messages as { role: string; content: { type: string }[] }[];
    expect(after[0]?.content[0]?.type).toBe("compaction");
    expect(JSON.stringify(after)).not.toContain("Go.");
    expect(last?.system).toEqual(first?.system);

    // The summary's own tokens are counted and paid for: Opus 5.5 at $4 in, $20 out.
    expect(result.usage?.raw).toMatchObject({ compactions: 1 });
    expect(result.usage?.turns).toBe(2);
    expect(result.usage?.costUsd).toBeCloseTo(
      (900 * 4 + 200 * 20 + 1_100 * 4 + 50 * 20 + 10 * 4 + 20 * 20) / 1e6,
      12,
    );
  });

  it("goes on with the conversation as it is when no summary could be written, and asks once", async () => {
    const read = tool("read");
    const api = fakeAnthropic({
      steps: [
        { calls: [{ name: "read", input: {} }], usage: { input: 2_000 } },
        { summary: null },
        { calls: [{ name: "read", input: {} }], usage: { input: 3_000 } },
        { text: "Done." },
      ],
    });
    const provider = claudeApiProvider({
      credential: { kind: "api-key", key: KEY },
      fetch: api.fetch,
      maxRetries: 0,
      compactAboveTokens: 1_000,
    });
    const session = provider.session({
      cwd: dir,
      readDirs: [],
      writeFile: join(dir, "out.json"),
      commands: [],
      model: "claude-opus-5-5",
      effort: "medium",
      logDir: join(dir, "log"),
      tools: [read],
    });
    const result = await session.send("Go.");
    expect(result.failure).toBeNull();
    expect(result.text).toBe("Done.");
    const asked = api.messages().filter((r) => r.body?.compaction !== undefined);
    expect(asked).toHaveLength(1);
    expect(JSON.stringify(api.messages().at(-1)?.body?.messages)).toContain("Go.");
  });
});
