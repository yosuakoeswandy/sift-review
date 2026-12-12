// A stand-in for the Copilot SDK, for tests of the provider that runs Copilot
// through it and of everything around it. It starts no runtime and reaches no
// network: each `send` plays a scripted round of model calls, calls Sift's
// functions through the handlers the session was given, refuses any other
// tool name the way the runtime does, and reports events as the runtime does.

import type {
  CopilotSdk,
  CopilotSdkClient,
  CopilotSdkEvent,
  CopilotSdkSession,
  CopilotSdkTool,
} from "./copilot-sdk.ts";

/** One call of the model: the tools it asks for, what it writes, and what the call cost. */
export interface FakeCopilotTurn {
  calls?: { name: string; args: unknown }[];
  text?: string;
  usage?: {
    model?: string;
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    /** AI credits in billionths; null for a call that reports none. */
    nanoAiu?: number | null;
    /** `complete` by default when there are credits. */
    status?: string;
    /** The premium-request multiplier. */
    cost?: number;
  };
}

/** What one `send` plays. */
export interface FakeCopilotRound {
  turns?: FakeCopilotTurn[];
  /** End the round with this error, after the turns. */
  error?: {
    errorType: string;
    message: string;
    statusCode?: number;
    providerErrorCode?: string;
  };
  /** Never go idle: the round ends when it is aborted. */
  hang?: boolean;
  /** `send` itself fails with this message. */
  sendFails?: string;
}

export interface FakeCopilotOptions {
  /** One per `send` of a session; the last repeats. */
  rounds: FakeCopilotRound[];
  /** `start` fails with this message. */
  startFails?: string;
  /** What `getQuota` answers, or the message it fails with. */
  quota?:
    | { quotaSnapshots: Record<string, { remainingPercentage?: number; resetDate?: string }> }
    | { fails: string };
  /** The runtime's version, as `getStatus` gives it. */
  version?: string;
  /**
   * What `listModels` answers, the message it fails with, or that it never
   * answers. By default Claude Haiku 5.5, which takes low, medium and high effort.
   */
  models?:
    { id: string; supportedReasoningEfforts?: string[] }[] | { fails: string } | { hangs: true };
}

export interface FakeToolCall {
  name: string;
  args: unknown;
  /** What the runtime gave the model back. */
  result: string;
  success: boolean;
}

export interface FakeCopilot {
  sdk: () => Promise<CopilotSdk>;
  /** The options of every client made, in order. */
  clients: Record<string, unknown>[];
  /** The configuration of every session made, in order. */
  sessions: Record<string, unknown>[];
  /** Every prompt sent. */
  prompts: string[];
  /** Every tool call of the model, Sift's and refused ones. */
  calls: FakeToolCall[];
  started: number;
  stopped: number;
  forceStopped: number;
  aborted: number;
  disconnected: number;
  quotaAsked: number;
}

export function fakeCopilot(options: FakeCopilotOptions): FakeCopilot {
  const fake: FakeCopilot = {
    sdk: () =>
      Promise.resolve({
        CopilotClient: FakeClient as never,
        RuntimeConnection: {
          forSpawnedStdio: (connection) => ({ kind: "spawned-stdio", ...connection }),
        },
      }),
    clients: [],
    sessions: [],
    prompts: [],
    calls: [],
    started: 0,
    stopped: 0,
    forceStopped: 0,
    aborted: 0,
    disconnected: 0,
    quotaAsked: 0,
  };

  class FakeClient implements CopilotSdkClient {
    constructor(clientOptions: Record<string, unknown>) {
      fake.clients.push(clientOptions);
    }

    start(): Promise<void> {
      fake.started++;
      return options.startFails ? Promise.reject(new Error(options.startFails)) : Promise.resolve();
    }

    stop(): Promise<Error[]> {
      fake.stopped++;
      return Promise.resolve([]);
    }

    forceStop(): Promise<void> {
      fake.forceStopped++;
      return Promise.resolve();
    }

    getStatus() {
      return Promise.resolve({ version: options.version ?? "1.0.125" });
    }

    readonly rpc = {
      account: {
        getQuota: () => {
          fake.quotaAsked++;
          const quota = options.quota ?? { quotaSnapshots: {} };
          return "fails" in quota ? Promise.reject(new Error(quota.fails)) : Promise.resolve(quota);
        },
      },
    };

    listModels() {
      const models = options.models ?? [
        { id: "claude-haiku-5.5", supportedReasoningEfforts: ["low", "medium", "high"] },
      ];
      if ("hangs" in models) return new Promise<never>(() => undefined);
      return "fails" in models ? Promise.reject(new Error(models.fails)) : Promise.resolve(models);
    }

    createSession(config: Record<string, unknown>): Promise<CopilotSdkSession> {
      fake.sessions.push(config);
      return Promise.resolve(new FakeSession(config));
    }
  }

  class FakeSession implements CopilotSdkSession {
    readonly sessionId = `fake-session-${fake.sessions.length}`;
    #round = 0;
    #abort: (() => void) | null = null;
    readonly #emit: (event: CopilotSdkEvent) => void;
    readonly #tools: CopilotSdkTool[];

    constructor(config: Record<string, unknown>) {
      const events = (config.events ?? {}) as { onEvent: (event: CopilotSdkEvent) => void };
      this.#emit = events.onEvent;
      const tools = (config.tools ?? {}) as { definitions?: CopilotSdkTool[] };
      this.#tools = tools.definitions ?? [];
      this.#emit({
        type: "session.start",
        data: { sessionId: this.sessionId, selectedModel: config.model, copilotVersion: "1.0.125" },
      });
    }

    async send({ prompt }: { prompt: string }): Promise<string> {
      fake.prompts.push(prompt);
      const round = options.rounds[Math.min(this.#round, options.rounds.length - 1)] ?? {};
      this.#round++;
      if (round.sendFails) throw new Error(round.sendFails);
      // As the runtime does: send returns, and the round plays out in events.
      void this.#play(round);
      return `message-${fake.prompts.length}`;
    }

    async #play(round: FakeCopilotRound): Promise<void> {
      let stopped = false;
      const aborted = new Promise<void>((resolve) => {
        this.#abort = () => {
          stopped = true;
          resolve();
        };
      });
      await Promise.resolve();
      this.#emit({ type: "user.message", data: {} });
      for (const turn of round.turns ?? []) {
        if (stopped) return;
        this.#emit({ type: "assistant.usage", data: usageData(turn.usage) });
        if (turn.text !== undefined) {
          this.#emit({ type: "assistant.message", data: { content: turn.text, messageId: "m" } });
        }
        for (const call of turn.calls ?? []) {
          if (stopped) return;
          this.#emit({
            type: "tool.execution_start",
            data: { toolName: call.name, arguments: call.args, toolCallId: "c" },
          });
          const tool = this.#tools.find((one) => one.name === call.name);
          let result: string;
          let success: boolean;
          if (!tool) {
            result = `Tool '${call.name}' does not exist. Available tools that can be called are ${this.#tools.map((one) => one.name).join(", ")}.`;
            success = false;
          } else {
            const answer = await tool.handler(call.args);
            result = typeof answer === "string" ? answer : answer.textResultForLlm;
            success = typeof answer === "string";
          }
          fake.calls.push({ name: call.name, args: call.args, result, success });
          this.#emit({
            type: "tool.execution_complete",
            data: { toolCallId: "c", success, result: { content: result } },
          });
        }
      }
      if (round.hang) {
        await aborted;
        this.#emit({ type: "session.idle", data: { aborted: true } });
        return;
      }
      if (round.error) this.#emit({ type: "session.error", data: round.error });
      this.#emit({ type: "session.idle", data: {} });
    }

    abort(): Promise<void> {
      fake.aborted++;
      this.#abort?.();
      return Promise.resolve();
    }

    disconnect(): Promise<void> {
      fake.disconnected++;
      return Promise.resolve();
    }
  }

  return fake;
}

function usageData(usage: FakeCopilotTurn["usage"] = {}): Record<string, unknown> {
  const nano = usage.nanoAiu === undefined ? 1_000_000 : usage.nanoAiu;
  return {
    model: usage.model ?? "fake-copilot-model",
    inputTokens: usage.inputTokens ?? 100,
    outputTokens: usage.outputTokens ?? 20,
    cacheReadTokens: usage.cacheReadTokens ?? 0,
    cacheWriteTokens: 0,
    cost: usage.cost ?? 1,
    ...(nano === null ? {} : { copilotUsage: { totalNanoAiu: nano, tokenDetails: [] } }),
    ...(nano === null && usage.status === undefined
      ? {}
      : { aiCreditsStatus: usage.status ?? "complete" }),
  };
}
