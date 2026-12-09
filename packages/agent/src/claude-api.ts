// The triage agent as a loop over the Anthropic API, inside the Sift process.
// No agent tool is started. The model can do nothing but call the functions
// Sift hands this provider (`SessionOptions.tools`): it has no shell, no file
// tools of its own, and no process that could read a disk or an environment
// on its behalf. The API key stays in this process, with the SDK's client.
// docs/architecture.md, section 7, describes the provider and what it touches.

import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import { ToolError } from "@anthropic-ai/sdk/lib/tools/ToolError";
import { VERSION as SDK_VERSION } from "@anthropic-ai/sdk/version";
import { checkApiKey, keyFailure, KEY_SENTENCES } from "./api-key.ts";
import { noBoundary } from "./boundary.ts";
import { localTime } from "./claude.ts";
import { ANTHROPIC_API, type ApiUsage } from "./key-proxy.ts";
import {
  isLongPrompt,
  MODEL_PRICES,
  promptTokens,
  requestCost,
  type ModelPrices,
  type RequestTokens,
} from "./prices.ts";
import { stopFailure } from "./process.ts";
import type {
  AgentCredential,
  AgentFailure,
  AgentProvider,
  AgentSession,
  AgentTool,
  CheckResult,
  RoundResult,
  SessionOptions,
  StopReason,
  Usage,
} from "./types.ts";

type BetaMessage = Anthropic.Beta.Messages.BetaMessage;
type BetaMessageParam = Anthropic.Beta.Messages.BetaMessageParam;

/** The model used when the setting names none: the one the other Claude provider uses. */
export const CLAUDE_API_DEFAULT_MODEL = "claude-haiku-5-5";

/** The longest answer of one request, in tokens. A whole triage fits several times over. */
const MAX_OUTPUT_TOKENS = 64_000;

/**
 * The conversation is summarized by the API once it is longer than this, in
 * tokens: half of the context window of every model in the price table, which
 * leaves room for a turn's tool results and the answer after it.
 */
export const COMPACT_ABOVE_TOKENS = 500_000;

/** Compaction on demand: https://platform.claude.com/docs/en/build-with-claude/compaction-on-demand */
const COMPACTION_BETA = "compact-2026-09-04";

/** What the summary must keep. The system prompt, with the method, stays in force by itself. */
const COMPACTION_INSTRUCTIONS = [
  "Summarize this pull request triage so that it can be finished from the summary alone. Keep:",
  "- which pull request and head commit it is, and what the description and commit messages say that matters;",
  "- for every changed file looked at so far: its path, the attention level and category chosen, the reason, and the focus ranges, with their line numbers;",
  "- every decision found so far, with its source, kind, impact and anchors (path, side and line numbers);",
  "- the risk tier chosen and its reasons, and any walkthrough flows, steps and slices already worked out, with their line ranges;",
  "- whether a triage has been submitted, what the validator last said about it, and what is still to do;",
  "- which files and parts of the diff have not been read yet.",
  "Line numbers must be exact; leave one out when unsure. Do not call any tool while writing this summary; answer with the summary text only.",
].join("\n");

/** A turn whose tool input the SDK could not read, or whose connection dropped, is asked for again this often. */
const TURN_RETRIES = 2;

export interface ClaudeApiOptions {
  /** The key that pays for the model. Null when none is set: the check then says how to set one. */
  credential?: Extract<AgentCredential, { kind: "api-key" }> | null;
  /** The Anthropic API's address. Tests point it at a stand-in. */
  apiUpstream?: string;
  /** For every request to the API; tests pass a stand-in. */
  fetch?: typeof fetch;
  /** How often the SDK repeats a request the API asks to be repeated; 2 by default. */
  maxRetries?: number;
  /** Summarize the conversation once it is longer than this many tokens. */
  compactAboveTokens?: number;
  /** The prices to compute costs with; the list prices by default. */
  prices?: Readonly<Record<string, ModelPrices>>;
}

export function claudeApiProvider(options: ClaudeApiOptions = {}): AgentProvider {
  const key = options.credential?.key ?? null;
  const upstream = (options.apiUpstream ?? ANTHROPIC_API).replace(/\/$/, "");
  const prices = options.prices ?? MODEL_PRICES;
  const compactAbove = options.compactAboveTokens ?? COMPACT_ABOVE_TOKENS;

  // Every setting the SDK would otherwise take from the environment or from a
  // profile on disk is given here, so the key and the address are these.
  const client = () =>
    new Anthropic({
      apiKey: key,
      baseURL: upstream,
      maxRetries: options.maxRetries ?? 2,
      logLevel: "off",
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });

  return {
    name: "claude-api",
    label: "Claude API",
    tested: true,
    defaultModel: CLAUDE_API_DEFAULT_MODEL,
    toolMode: "functions",
    credential: "api-key",
    boundary: noBoundary,

    async check(): Promise<CheckResult> {
      if (!key) return { ok: false, failure: NO_KEY };
      const refused = await checkApiKey(key, {
        upstream,
        ...(options.fetch ? { fetch: options.fetch } : {}),
      });
      if (refused) return { ok: false, failure: refused };
      return { ok: true, version: `Anthropic SDK ${SDK_VERSION}`, account: "API key" };
    },

    session(session: SessionOptions): AgentSession {
      const id = randomUUID();
      const tools = (session.tools ?? []).map(runnable);
      const totals = emptyTotals();
      // The whole conversation, kept for the run: a later prompt continues it.
      let messages: BetaMessageParam[] = [];
      let round = 0;
      // Set when the API could not write a summary: asking again each turn would pay for nothing.
      let summaryFailed = false;

      return {
        id,
        async send(prompt): Promise<RoundResult> {
          const started = Date.now();
          const logFile = join(session.logDir, `round-${round}.jsonl`);
          round++;
          mkdirSync(session.logDir, { recursive: true });
          const log = (event: Record<string, unknown>) =>
            appendFileSync(logFile, JSON.stringify(event) + "\n");
          const before = { ...totals };
          let text: string | null = null;

          const done = (failure: AgentFailure | null): RoundResult => {
            const usage = usageOf(totals);
            log({ type: "result", failure, usage });
            return {
              sessionId: id,
              model: session.model,
              usage,
              apiUsage: apiUsageSince(before, totals),
              denied: [],
              durationMs: Date.now() - started,
              failure,
              text: failure ? null : text,
            };
          };

          if (!key) return done(NO_KEY);
          const modelPrices = prices[session.model];
          if (!modelPrices) return done(noPrice(session.model, Object.keys(prices)));
          if (session.signal?.aborted) return done(stopFailure(reasonOf(session.signal)));

          session.onEvent?.({ type: "started", model: session.model, sessionId: id });
          log({ type: "started", model: session.model, sessionId: id, prompt });
          messages.push({ role: "user", content: prompt });

          const api = client();
          let failure: AgentFailure | null = null;
          let retries = 0;
          for (;;) {
            const runner = api.beta.messages.toolRunner(
              {
                model: session.model,
                max_tokens: MAX_OUTPUT_TOKENS,
                // The method is the same for every run, so it is cached on its own;
                // the breakpoint the API places itself follows the conversation.
                system: (session.system ?? []).map((part, index) => ({
                  type: "text" as const,
                  text: part,
                  ...(index === 0 ? { cache_control: { type: "ephemeral" as const } } : {}),
                })),
                cache_control: { type: "ephemeral" },
                tools,
                messages,
                betas: [COMPACTION_BETA],
                // The whole history goes with every request: nothing of a run is kept by the API.
                thread: false,
                stream: true,
              },
              session.signal ? { signal: session.signal } : {},
            );
            try {
              for await (const stream of runner) {
                const message = await stream.finalMessage();
                retries = 0;
                failure = null;
                const context = count(totals, modelPrices, message);
                log({ type: "assistant", message });
                for (const block of message.content) {
                  if (block.type === "tool_use") {
                    session.onEvent?.({
                      type: "tool",
                      name: block.name,
                      input: describeInput(block.input),
                    });
                  } else if (block.type === "text" && block.text !== "") {
                    session.onEvent?.({ type: "text", text: block.text });
                  }
                }
                if (message.content.some((block) => block.type === "compaction")) {
                  // The runner puts a summary in the conversation's place, and
                  // goes on with the conversation as it was when there is none.
                  summaryFailed = !message.content.some(
                    (block) => block.type === "compaction" && block.content,
                  );
                  continue;
                }
                if (message.stop_reason === "tool_use") {
                  // The runner keeps what the tools answered and sends it with the next request.
                  const results = await runner.generateToolResponse();
                  if (results) log({ type: "tool_results", content: results.content });
                  if (context > compactAbove && !summaryFailed) {
                    runner.compactBeforeNextTurn({
                      type: "summarize",
                      instructions: COMPACTION_INSTRUCTIONS,
                    });
                  }
                  continue;
                }
                failure = endOf(message);
                text = message.content
                  .flatMap((block) => (block.type === "text" ? [block.text] : []))
                  .join("\n")
                  .trim();
              }
              messages = [...runner.params.messages];
              break;
            } catch (error) {
              if (session.signal?.aborted) {
                failure = stopFailure(reasonOf(session.signal));
                break;
              }
              log({ type: "error", error: describeError(error) });
              if (error instanceof Anthropic.APIError && !isDroppedConnection(error)) {
                failure = apiFailure(error);
                break;
              }
              // Not an answer of the API's: tool input the SDK could not read, or a
              // connection that dropped. The turn never joined the conversation, so
              // it is asked for again from where the conversation stands.
              if (retries++ >= TURN_RETRIES) {
                failure = unreachable(error);
                break;
              }
              messages = [...runner.params.messages];
            }
          }
          return done(failure);
        },
      };
    },
  };
}

const NO_KEY: AgentFailure = {
  kind: "api-key",
  message:
    "ANTHROPIC_API_KEY is not set: the Claude API provider pays for each run with an Anthropic API key. Set it in Sift's environment and start Sift again.",
};

function noPrice(model: string, known: string[]): AgentFailure {
  return {
    kind: "unknown-model",
    message: `The Claude API provider cannot use the model ${model}.`,
    toolMessage: `Sift has no price for ${model}, so it could not count what a run costs. It has prices for: ${known.join(", ")}.`,
  };
}

function reasonOf(signal: AbortSignal): StopReason {
  return signal.reason === "time-limit" ? "time-limit" : "stopped";
}

/** One of Sift's tools as the SDK's tool runner takes it. */
function runnable(tool: AgentTool) {
  return betaTool({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema as { type: "object" },
    // A long input, such as a whole triage, arrives as it is written. The API
    // then checks nothing about it: every tool of Sift's checks its own arguments.
    eager_input_streaming: true,
    async run(input, context) {
      const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
      const answer = await tool.call(args, context?.signal ?? new AbortController().signal);
      if (answer.isError) throw new ToolError(answer.text);
      return answer.text;
    },
  });
}

interface Totals {
  /** Requests the model answered. */
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  /** Requests billed at the prices for long prompts. */
  longPromptRequests: number;
  /** Times the conversation was summarized. */
  compactions: number;
}

function emptyTotals(): Totals {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    costUsd: 0,
    longPromptRequests: 0,
    compactions: 0,
  };
}

/**
 * Add what a response reports to the totals, and return how long the
 * conversation now is, in tokens. With a summary the response lists each
 * sampling step on its own, and the top-level counts leave the summary's out.
 */
function count(totals: Totals, prices: ModelPrices, message: BetaMessage): number {
  const usage = message.usage;
  const steps =
    usage.iterations && usage.iterations.length > 0
      ? usage.iterations
      : [{ ...usage, type: "message" as const }];
  let context = 0;
  for (const step of steps) {
    const written = step.cache_creation_input_tokens ?? 0;
    const hour = step.cache_creation?.ephemeral_1h_input_tokens ?? 0;
    const tokens: RequestTokens = {
      input: step.input_tokens,
      cacheWrite5m: written - hour,
      cacheWrite1h: hour,
      cacheRead: step.cache_read_input_tokens ?? 0,
      output: step.output_tokens,
    };
    totals.inputTokens += tokens.input;
    totals.outputTokens += tokens.output;
    totals.cacheReadTokens += tokens.cacheRead;
    totals.cacheWriteTokens += written;
    totals.costUsd += requestCost(prices, tokens);
    if (isLongPrompt(prices, tokens)) totals.longPromptRequests++;
    if (step.type === "compaction") totals.compactions++;
    else {
      totals.requests++;
      context = promptTokens(tokens) + tokens.output;
    }
  }
  return context;
}

/** The session's totals in the shape every provider reports. */
function usageOf(totals: Totals): Usage {
  return {
    costUsd: totals.costUsd,
    turns: totals.requests,
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cacheReadTokens: totals.cacheReadTokens,
    cacheWriteTokens: totals.cacheWriteTokens,
    planUtilization: null,
    raw: {
      longPromptRequests: totals.longPromptRequests,
      compactions: totals.compactions,
    },
  };
}

/** What the API counted during one round. */
function apiUsageSince(before: Totals, now: Totals): ApiUsage {
  return {
    requests: now.requests + now.compactions - before.requests - before.compactions,
    inputTokens: now.inputTokens - before.inputTokens,
    outputTokens: now.outputTokens - before.outputTokens,
    cacheReadTokens: now.cacheReadTokens - before.cacheReadTokens,
    cacheWriteTokens: now.cacheWriteTokens - before.cacheWriteTokens,
  };
}

/** Why the model's last answer is not the end of a finished round; null when it is. */
function endOf(message: BetaMessage): AgentFailure | null {
  switch (message.stop_reason) {
    case "end_turn":
    case "stop_sequence":
      return null;
    case "refusal": {
      const details = message.stop_details;
      const category = details?.category ? ` (category: ${details.category})` : "";
      return {
        kind: "agent-error",
        message: `The model declined to go on with this pull request${category}: something in it matched one of Anthropic's safety filters. Run the triage again, or set another model.`,
        ...(details?.explanation ? { toolMessage: details.explanation } : {}),
      };
    }
    case "max_tokens":
      return {
        kind: "agent-error",
        message: `The model's answer was cut off at ${MAX_OUTPUT_TOKENS} tokens before it was finished. Run the triage again.`,
      };
    case "model_context_window_exceeded":
      return {
        kind: "agent-error",
        message:
          "The conversation outgrew the model's context window before the triage was done. The pull request is too large for this model.",
      };
    default:
      return {
        kind: "agent-error",
        message: `The model stopped without finishing (${String(message.stop_reason)}). Run the triage again.`,
      };
  }
}

/** A connection that failed or timed out, as against an answer of the API's. */
function isDroppedConnection(error: unknown): boolean {
  return error instanceof Anthropic.APIConnectionError;
}

function unreachable(error: unknown): AgentFailure {
  if (isDroppedConnection(error)) {
    return {
      kind: "agent-error",
      message:
        "Sift could not reach the Anthropic API. Check the connection and run the triage again.",
    };
  }
  return {
    kind: "agent-error",
    message: "The model's answer could not be read. Run the triage again.",
    toolMessage: error instanceof Error ? error.message : String(error),
  };
}

/** The failure an error answer of the API means, with a sentence a person can act on. */
export function apiFailure(error: InstanceType<typeof Anthropic.APIError>): AgentFailure {
  const said = error.apiMessage ?? undefined;
  const toolMessage = said ? { toolMessage: said } : {};
  if (error instanceof Anthropic.RateLimitError) {
    // The spend limit of the key's organization: no waiting gets past it.
    if (error.errorCode === "enforced_spend_limit_reached") {
      return {
        kind: "api-key",
        message:
          "The Anthropic API key's organization has reached its spend limit. Raise the limit in the Claude Console, or wait until it starts again.",
        ...toolMessage,
      };
    }
    const resetsAt = resetTime(error.headers);
    return {
      kind: "usage-limit",
      message: resetsAt
        ? `The Anthropic API key is over its rate limit. It is free again at ${localTime(resetsAt)}; run the triage again after that.`
        : KEY_SENTENCES.rateLimited,
      ...toolMessage,
      ...(resetsAt ? { resetsAt } : {}),
    };
  }
  const ofKey = keyFailure({ status: error.status ?? 0, type: error.type });
  if (ofKey) return { ...ofKey, ...toolMessage };
  if (error instanceof Anthropic.NotFoundError) {
    return {
      kind: "unknown-model",
      message: "The Anthropic API does not know this model, or the key may not use it.",
      ...toolMessage,
    };
  }
  if (error instanceof Anthropic.InternalServerError) {
    return {
      kind: "agent-error",
      message: `The Anthropic API is overloaded or failing (status ${error.status}). Run the triage again in a few minutes.`,
      ...toolMessage,
    };
  }
  return {
    kind: "agent-error",
    message: `The Anthropic API refused a request of the run (status ${error.status ?? "unknown"}).`,
    ...toolMessage,
  };
}

/** When a rate limit is over, from the headers of the answer that reported it. */
function resetTime(headers: Headers | undefined, now: number = Date.now()): string | null {
  if (!headers) return null;
  const wait = Number(headers.get("retry-after"));
  if (headers.get("retry-after") !== null && Number.isFinite(wait) && wait >= 0) {
    return new Date(now + wait * 1000).toISOString();
  }
  // Without it: the limits that have nothing left say when they are full again.
  const times: number[] = [];
  for (const limit of ["requests", "tokens", "input-tokens", "output-tokens"]) {
    if (headers.get(`anthropic-ratelimit-${limit}-remaining`) !== "0") continue;
    const at = Date.parse(headers.get(`anthropic-ratelimit-${limit}-reset`) ?? "");
    if (Number.isFinite(at)) times.push(at);
  }
  return times.length > 0 ? new Date(Math.max(...times)).toISOString() : null;
}

function describeInput(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const value = input as Record<string, unknown>;
  for (const key of ["path", "pattern", "file", "query"]) {
    if (typeof value[key] === "string") return value[key];
  }
  const text = JSON.stringify(value);
  return text.length > 200 ? `${text.slice(0, 200)}…` : text;
}

function describeError(error: unknown): Record<string, unknown> {
  if (error instanceof Anthropic.APIError) {
    return {
      name: error.name,
      status: error.status ?? null,
      type: error.type,
      message: error.message,
    };
  }
  return error instanceof Error
    ? { name: error.name, message: error.message }
    : { message: String(error) };
}
