// A provider that plays a scripted run, for tests of everything around the
// agent. It starts no program.

import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { noBoundary, type Boundary } from "./boundary.ts";
import type { ApiUsage } from "./key-proxy.ts";
import { stopFailure } from "./process.ts";
import type {
  AgentCredential,
  AgentEvent,
  AgentFailure,
  AgentProvider,
  CheckResult,
  ProviderName,
  RoundResult,
  SessionOptions,
  ToolMode,
  Usage,
} from "./types.ts";

export interface FakeRound {
  /** Written to the output file: text, or a value written as JSON. Left alone when undefined. */
  write?: string | object | ((options: SessionOptions) => string | object);
  /** Reported as they come, before the round ends. */
  events?: AgentEvent[];
  /** The round ends with this instead of finishing. */
  failure?: AgentFailure;
  /** The round runs until it is stopped from outside. */
  hang?: boolean;
  /** Called when the round starts, before anything is written. */
  onStart?: (options: SessionOptions) => void | Promise<void>;
  /** What the tool reports it used; a made-up count when undefined. */
  usage?: Usage | null;
  /** What a key proxy counted; none when undefined. */
  apiUsage?: ApiUsage;
}

export interface FakeScript {
  check?: CheckResult;
  /** One per prompt sent; the last repeats when there are more prompts. */
  rounds: FakeRound[];
  model?: string;
  tested?: boolean;
  /** The provider to act as; `claude` by default. */
  name?: ProviderName;
  /** How it takes Sift's tools; `mcp` by default. */
  toolMode?: ToolMode;
  /** What pays for the model; `login` by default. */
  credential?: AgentCredential["kind"];
  /** What surrounds a run; nothing by default. It starts no process, so the boundary is only reported. */
  boundary?: Boundary;
}

export interface FakeProvider extends AgentProvider {
  /** The options of each session and the prompts sent to it, in order. */
  readonly sessions: { options: SessionOptions; prompts: string[] }[];
}

const USAGE: Usage = {
  costUsd: 0.01,
  turns: 3,
  inputTokens: 10,
  outputTokens: 20,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  planUtilization: null,
  raw: null,
};

export function fakeProvider(script: FakeScript): FakeProvider {
  const sessions: FakeProvider["sessions"] = [];
  const model = script.model ?? "fake-model-1";
  return {
    name: script.name ?? "claude",
    label: "Fake agent",
    tested: script.tested ?? true,
    defaultModel: "fake-default",
    toolMode: script.toolMode ?? "mcp",
    credential: script.credential ?? "login",
    boundary: script.boundary ?? noBoundary,
    sessions,
    async check() {
      return script.check ?? { ok: true, version: "1.0.0", account: null };
    },
    session(options) {
      const record = { options, prompts: [] as string[] };
      sessions.push(record);
      const id = randomUUID();
      return {
        id,
        async send(prompt): Promise<RoundResult> {
          const index = record.prompts.length;
          record.prompts.push(prompt);
          const round = script.rounds[Math.min(index, script.rounds.length - 1)] ?? {};
          const started = Date.now();
          const done = (failure: AgentFailure | null): RoundResult => ({
            sessionId: id,
            model,
            usage:
              round.usage !== undefined ? round.usage : { ...USAGE, costUsd: 0.01 * (index + 1) },
            apiUsage: round.apiUsage ?? null,
            denied: [],
            durationMs: Date.now() - started,
            failure,
            text: failure ? null : "Done.",
          });
          mkdirSync(options.logDir, { recursive: true });
          writeFileSync(join(options.logDir, `round-${index}.jsonl`), `{"type":"fake"}\n`);
          options.onEvent?.({ type: "started", model, sessionId: id });
          if (options.signal?.aborted) return done(stopFailure(reason(options.signal)));
          await round.onStart?.(options);
          for (const event of round.events ?? []) options.onEvent?.(event);
          if (round.hang) {
            const signal = options.signal;
            if (!signal) throw new Error("A hanging fake round needs a signal to stop it.");
            await new Promise<void>((resolve) => {
              if (signal.aborted) resolve();
              else signal.addEventListener("abort", () => resolve(), { once: true });
            });
            return done(stopFailure(reason(signal)));
          }
          if (round.write !== undefined) {
            const value = typeof round.write === "function" ? round.write(options) : round.write;
            writeFileSync(
              options.writeFile,
              typeof value === "string" ? value : JSON.stringify(value, null, 2),
            );
          }
          return done(round.failure ?? null);
        },
      };
    },
  };
}

function reason(signal: AbortSignal) {
  return signal.reason === "time-limit" ? ("time-limit" as const) : ("stopped" as const);
}
