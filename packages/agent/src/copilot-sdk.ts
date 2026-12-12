// GitHub Copilot through the Copilot SDK, with Sift's functions as the
// model's only tools. Not to be confused with the Copilot CLI provider
// (`copilot.ts`), which starts the `copilot` command with its own tools.
//
// The SDK starts GitHub's agent runtime as a child process and speaks to it
// over its standard input and output. That runtime is a whole coding agent:
// what keeps its model to Sift's functions is a setting of the runtime
// (`mode: "empty"` and `availableTools`), enforced by GitHub's code where a
// tool call is dispatched, not by Sift's. Each setting below that this rests
// on is marked "Condition". They were checked against the runtime of the SDK
// version pinned in package.json; `scripts/copilot-sdk/check.ts` checks them
// again, in the image, and must pass before the version changes.
// docs/architecture.md, section 7, describes the provider.

import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiUsage } from "./api-key.ts";
import { localTime } from "./claude.ts";
import { USD_PER_AI_CREDIT } from "./prices.ts";
import { stopFailure } from "./process.ts";
import type {
  AgentEvent,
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

/** The version in package.json, pinned exactly. A test holds the two together. */
export const COPILOT_SDK_VERSION = "1.0.34";

/** Copilot picks the model. The resolved model is recorded from what the runtime reports. */
export const COPILOT_SDK_DEFAULT_MODEL = "auto";

/** The built-in GitHub MCP server, which connects with the session's token unless disabled. */
const GITHUB_MCP_SERVER = "github-mcp-server";

/**
 * Names of Sift's environment the runtime gets, besides the ones set below:
 * finding programs, the language, and a deployment's proxy and certificates.
 * Never a token or a key.
 */
const PASSED = [
  "PATH",
  "LANG",
  "LC_ALL",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
];

/** How long the runtime gets to stop by itself before it is killed. */
const STOP_GRACE_MS = 5_000;

// --- The part of the SDK this provider uses, so that tests can stand in for it.

export interface CopilotSdkEvent {
  type: string;
  data?: unknown;
}

export interface CopilotSdkTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  skipPermission: true;
  handler: (args: unknown) => Promise<string | { textResultForLlm: string; resultType: "failure" }>;
}

export interface CopilotSdkSession {
  readonly sessionId: string;
  send(options: { prompt: string }): Promise<string>;
  abort(): Promise<void>;
  disconnect(): Promise<void>;
}

export interface CopilotSdkClient {
  start(): Promise<void>;
  stop(): Promise<Error[]>;
  forceStop(): Promise<void>;
  getStatus(): Promise<{ version: string }>;
  createSession(config: Record<string, unknown>): Promise<CopilotSdkSession>;
  readonly rpc: {
    account: {
      getQuota(params: Record<string, never>): Promise<{
        quotaSnapshots: Record<
          string,
          { remainingPercentage?: number; resetDate?: string } | undefined
        >;
      }>;
    };
  };
}

export interface CopilotSdk {
  CopilotClient: new (options: Record<string, unknown>) => CopilotSdkClient;
}

/** A model endpoint of one's own in place of Copilot's, for checking the runtime without spending. */
export interface CopilotSdkModelProvider {
  type: "openai";
  baseUrl: string;
  apiKey: string;
}

export interface CopilotSdkOptions {
  /**
   * A token made for one run, for `sift serve`: an installation token of
   * Sift's GitHub App on the repository's organization, whose Copilot pays.
   */
  runToken?: () => Promise<string>;
  /** A token of the person's own, for the local `sift` (`COPILOT_GITHUB_TOKEN`). */
  token?: string | null;
  /** The environment to take the passed names from. */
  env?: NodeJS.ProcessEnv;
  /** Loads the SDK; tests pass a stand-in. */
  sdk?: () => Promise<CopilotSdk>;
  /** Only for checking the runtime: a model of one's own in place of Copilot's. Spends nothing. */
  modelProvider?: CopilotSdkModelProvider;
}

const loadSdk = async (): Promise<CopilotSdk> =>
  (await import("@github/copilot-sdk")) as unknown as CopilotSdk;

/**
 * The runtime's environment. Condition: it is given explicitly, or the
 * runtime inherits all of Sift's, keys and the App's private key included.
 * The SDK adds the token, `COPILOT_HOME` and `COPILOT_DISABLE_KEYTAR`.
 */
export function copilotRuntimeEnv(
  folders: { state: string; home: string; tmp: string },
  from: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASSED) {
    const value = from[name];
    if (value !== undefined) env[name] = value;
  }
  return {
    ...env,
    HOME: folders.home,
    TMPDIR: folders.tmp,
    // The runtime runs `git rev-parse` in its working folder; it finds no
    // repository above the run's folder, such as one the data directory is in.
    GIT_CEILING_DIRECTORIES: folders.state,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };
}

/** The folders of a run that the runtime uses, all beneath `stateDir`. */
export function copilotFolders(stateDir: string) {
  return {
    state: stateDir,
    /** The runtime's own home (`baseDirectory`): its transcript and settings. */
    base: join(stateDir, "copilot"),
    /** `HOME`, where it writes a device id. */
    home: join(stateDir, "home"),
    tmp: join(stateDir, "tmp"),
    /** Its working folder: empty, outside any repository. */
    cwd: join(stateDir, "cwd"),
  };
}

/** The client's options. Every condition that is a setting of the client is here. */
export function copilotClientOptions(
  folders: ReturnType<typeof copilotFolders>,
  token: string | null,
  env: NodeJS.ProcessEnv,
): Record<string, unknown> {
  return {
    // Condition: empty mode. The default mode loads the working folder's
    // instruction files and hooks, and runs a hook even with the tool filter.
    mode: "empty",
    // Condition: the runtime's home in the run's folder, deleted with it.
    baseDirectory: folders.base,
    // Condition: an empty working folder, never the checkout. The runtime
    // reads `.github/allowed_models.txt` and `.github/lsp.json` there.
    workingDirectory: folders.cwd,
    env: copilotRuntimeEnv(folders, env),
    // Only this token: none of the environment's, no stored sign-in.
    useLoggedInUser: false,
    ...(token ? { gitHubToken: token } : {}),
    logLevel: "error",
  };
}

/** The session's options. Every condition that is a setting of the session is here. */
export function copilotSessionOptions(
  session: Pick<SessionOptions, "model" | "system">,
  folders: ReturnType<typeof copilotFolders>,
  tools: CopilotSdkTool[],
  onEvent: (event: CopilotSdkEvent) => void,
  modelProvider?: CopilotSdkModelProvider,
): Record<string, unknown> {
  return {
    model: session.model,
    tools,
    // Condition: only the caller's functions. The runtime refuses a built-in
    // tool the model calls by name, when the call is dispatched.
    availableTools: ["custom:*"],
    // Condition: the built-in GitHub MCP server is off. It would connect with
    // the token, and an installation token holds the App's permissions.
    disabledMcpServers: [GITHUB_MCP_SERVER],
    workingDirectory: folders.cwd,
    systemMessage: { mode: "replace", content: (session.system ?? []).join("\n\n") },
    // Nothing of Sift's asks for permission; anything else that does is refused.
    onPermissionRequest: () => ({ kind: "reject" }),
    onEvent,
    ...(modelProvider ? { provider: modelProvider } : {}),
  };
}

function sdkTool(tool: AgentTool, signal: () => AbortSignal): CopilotSdkTool {
  return {
    name: tool.name,
    description: tool.description,
    parameters: tool.inputSchema,
    skipPermission: true,
    async handler(args) {
      const value = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
      const answer = await tool.call(value, signal());
      return answer.isError
        ? { textResultForLlm: answer.text, resultType: "failure" }
        : answer.text;
    },
  };
}

export function copilotSdkProvider(options: CopilotSdkOptions = {}): AgentProvider {
  const organization = options.runToken !== undefined;
  const sdk = options.sdk ?? loadSdk;
  const env = options.env ?? process.env;

  /** A token for this run, or why there is none. */
  const tokenForRun = async (): Promise<string | AgentFailure | null> => {
    if (options.modelProvider) return null;
    if (options.runToken) {
      try {
        return await options.runToken();
      } catch (error) {
        return {
          kind: "github",
          message: `Sift could not get a token for Copilot from its GitHub App: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
    return options.token ? options.token : NO_TOKEN;
  };

  return {
    name: "copilot-sdk",
    label: "GitHub Copilot SDK",
    tested: false,
    defaultModel: COPILOT_SDK_DEFAULT_MODEL,
    toolMode: "functions",
    credential: organization ? "organization" : "login",

    async check(): Promise<CheckResult> {
      if (!organization && !options.token && !options.modelProvider) {
        return { ok: false, failure: NO_TOKEN };
      }
      // A run's own folders do not exist yet: the runtime gets a passing one.
      const dir = mkdtempSync(join(tmpdir(), "sift-copilot-check-"));
      const folders = copilotFolders(dir);
      for (const folder of [folders.base, folders.home, folders.tmp, folders.cwd]) {
        mkdirSync(folder, { recursive: true, mode: 0o700 });
      }
      let client: CopilotSdkClient | null = null;
      try {
        const loaded = await sdk();
        // On a server there is no repository yet to make a token for: only
        // whether the runtime starts is checked.
        const token = organization ? null : (options.token ?? null);
        client = new loaded.CopilotClient(copilotClientOptions(folders, token, env));
        await client.start();
        const status = await client.getStatus();
        if (token) {
          try {
            // A real call that costs nothing. `getAuthStatus` would take any string.
            await client.rpc.account.getQuota({});
          } catch (error) {
            return {
              ok: false,
              failure: {
                kind: "not-signed-in",
                message:
                  "GitHub did not accept the token in COPILOT_GITHUB_TOKEN for Copilot. Set a token of an account with Copilot: `gh auth token`, or a fine-grained token with the Copilot Requests permission.",
                toolMessage: errorMessage(error),
              },
            };
          }
        }
        return {
          ok: true,
          version: `Copilot SDK ${COPILOT_SDK_VERSION}, runtime ${status.version}`,
          account: organization
            ? "Each repository's organization, through Sift's GitHub App"
            : "Token in COPILOT_GITHUB_TOKEN",
        };
      } catch (error) {
        return {
          ok: false,
          failure: {
            kind: "not-installed",
            message:
              "The Copilot runtime did not start. It comes with the @github/copilot-sdk package of this platform; run pnpm install again.",
            toolMessage: errorMessage(error),
          },
        };
      } finally {
        await stopClient(client);
        rmSync(dir, { recursive: true, force: true });
      }
    },

    session(session: SessionOptions): AgentSession {
      const id = randomUUID();
      const tools = session.tools ?? [];
      const totals = emptyTotals();
      const stopped = new AbortController().signal;
      let client: CopilotSdkClient | null = null;
      let sdkSession: CopilotSdkSession | null = null;
      let model: string | null = null;
      let roundIndex = 0;
      /** The round in progress: where its events go, and how it ends. */
      let current: {
        log: (event: unknown) => void;
        text: string | null;
        /** Set when an error came: the idle that follows it does not end the round as done. */
        failed: boolean;
        end: (failure: AgentFailure | null) => void;
      } | null = null;

      const onEvent = (event: CopilotSdkEvent) => {
        current?.log(event);
        const data = (event.data ?? {}) as Record<string, unknown>;
        switch (event.type) {
          case "session.start":
            session.onEvent?.({
              type: "started",
              model: str(data.selectedModel),
              sessionId: str(data.sessionId),
            });
            return;
          case "tool.execution_start":
            session.onEvent?.({
              type: "tool",
              name: str(data.toolName) ?? "?",
              input: describeInput(data.arguments),
            });
            return;
          case "assistant.message": {
            const content = str(data.content);
            if (content && !data.parentToolCallId) {
              if (current) current.text = content;
              session.onEvent?.({ type: "text", text: content });
            }
            return;
          }
          case "assistant.usage":
            model = str(data.model) ?? model;
            count(totals, data);
            return;
          case "session.error": {
            const round = current;
            if (!round) return;
            round.failed = true;
            void failureOf(data, organization, client).then((failure) => round.end(failure));
            return;
          }
          case "session.idle":
            if (current && !current.failed) current.end(null);
            return;
          default:
            session.onEvent?.({ type: "other", raw: event } satisfies AgentEvent);
        }
      };

      /** Start the runtime and the session, the first time. */
      const open = async (): Promise<CopilotSdkSession | AgentFailure> => {
        const token = await tokenForRun();
        if (token !== null && typeof token !== "string") return token;
        if (!session.stateDir) {
          return {
            kind: "agent-error",
            message: "The Copilot SDK provider needs a folder of the run for the runtime's files.",
          };
        }
        const folders = copilotFolders(session.stateDir);
        for (const folder of [folders.base, folders.home, folders.tmp, folders.cwd]) {
          mkdirSync(folder, { recursive: true, mode: 0o700 });
        }
        const loaded = await sdk();
        // One client per run, with the token made for it: an installation
        // token lasts an hour, longer than a run may.
        client = new loaded.CopilotClient(copilotClientOptions(folders, token, env));
        await client.start();
        return (sdkSession = await client.createSession(
          copilotSessionOptions(
            session,
            folders,
            tools.map((tool) => sdkTool(tool, () => session.signal ?? stopped)),
            onEvent,
            options.modelProvider,
          ),
        ));
      };

      return {
        id,

        async send(prompt): Promise<RoundResult> {
          const started = Date.now();
          const logFile = join(session.logDir, `round-${roundIndex}.jsonl`);
          roundIndex++;
          mkdirSync(session.logDir, { recursive: true });
          const log = (event: unknown) => appendFileSync(logFile, JSON.stringify(event) + "\n");
          const before = { ...totals };
          let text: string | null = null;

          const done = (failure: AgentFailure | null): RoundResult => {
            const usage = usageOf(totals);
            log({ type: "result", failure, usage });
            return {
              sessionId: sdkSession?.sessionId ?? id,
              model: model ?? session.model,
              usage,
              apiUsage: apiUsageSince(before, totals),
              denied: [],
              durationMs: Date.now() - started,
              failure,
              text: failure ? null : text,
            };
          };

          if (session.signal?.aborted) return done(stopFailure(reasonOf(session.signal)));
          log({ type: "prompt", prompt });

          let ended!: (failure: AgentFailure | null) => void;
          const outcome = new Promise<AgentFailure | null>((resolve) => (ended = resolve));
          let settled = false;
          current = {
            log,
            text: null,
            failed: false,
            end: (failure) => {
              if (settled) return;
              settled = true;
              ended(failure);
            },
          };
          const round = current;
          const onAbort = () => {
            void sdkSession?.abort().catch(() => undefined);
            round.end(stopFailure(reasonOf(session.signal ?? stopped)));
          };
          session.signal?.addEventListener("abort", onAbort, { once: true });
          try {
            const opened = sdkSession ?? (await open());
            if ("kind" in opened) return done(opened);
            if (session.signal?.aborted) return done(stopFailure(reasonOf(session.signal)));
            await opened.send({ prompt });
            const failure = await outcome;
            text = round.text;
            return done(failure);
          } catch (error) {
            if (session.signal?.aborted) return done(stopFailure(reasonOf(session.signal)));
            log({ type: "error", message: errorMessage(error) });
            return done(failureOfMessage(errorMessage(error), organization));
          } finally {
            session.signal?.removeEventListener("abort", onAbort);
            current = null;
          }
        },

        async close() {
          await sdkSession?.disconnect().catch(() => undefined);
          sdkSession = null;
          await stopClient(client);
          client = null;
        },
      };
    },
  };
}

const NO_TOKEN: AgentFailure = {
  kind: "not-signed-in",
  message:
    "COPILOT_GITHUB_TOKEN is not set: the Copilot SDK provider runs on a token of an account with Copilot. Set it in Sift's environment, for example to `gh auth token`, and start Sift again.",
};

async function stopClient(client: CopilotSdkClient | null): Promise<void> {
  if (!client) return;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), STOP_GRACE_MS);
  });
  try {
    const result = await Promise.race([client.stop().then(() => "stopped" as const), late]);
    if (result === "late") await client.forceStop();
  } catch {
    await client.forceStop().catch(() => undefined);
  } finally {
    clearTimeout(timer);
  }
}

function reasonOf(signal: AbortSignal): StopReason {
  return signal.reason === "time-limit" ? "time-limit" : "stopped";
}

// --- Usage and cost.

interface Totals {
  /** Model calls the runtime reported. */
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** AI credits, in billionths, summed over the calls that reported them. */
  nanoAiu: number;
  /** Calls that reported no complete amount of AI credits. */
  callsWithoutCredits: number;
  /** Premium requests, by the multiplier each call reported. */
  premiumRequests: number;
  models: string[];
}

function emptyTotals(): Totals {
  return {
    calls: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    nanoAiu: 0,
    callsWithoutCredits: 0,
    premiumRequests: 0,
    models: [],
  };
}

/** Add what one `assistant.usage` event reports. */
function count(totals: Totals, data: Record<string, unknown>): void {
  totals.calls++;
  totals.inputTokens += num(data.inputTokens) ?? 0;
  totals.outputTokens += num(data.outputTokens) ?? 0;
  totals.cacheReadTokens += num(data.cacheReadTokens) ?? 0;
  totals.cacheWriteTokens += num(data.cacheWriteTokens) ?? 0;
  totals.premiumRequests += num(data.cost) ?? 0;
  const model = str(data.model);
  if (model && !totals.models.includes(model)) totals.models.push(model);
  // GitHub's own words: with a status other than complete, a total "remains
  // the reported subtotal; zero is not a claim of free usage".
  const usage = (data.copilotUsage ?? {}) as Record<string, unknown>;
  const nano = num(usage.totalNanoAiu);
  if (nano !== null && data.aiCreditsStatus === "complete") totals.nanoAiu += nano;
  else totals.callsWithoutCredits++;
}

/**
 * The run's cost from the AI credits the runtime reported. Null, never a
 * guess, when a call reported none or only part: `raw.callsWithoutCredits`
 * then says how many.
 */
export function copilotCostUsd(totals: Pick<Totals, "nanoAiu" | "callsWithoutCredits">) {
  return totals.callsWithoutCredits > 0 ? null : (totals.nanoAiu / 1e9) * USD_PER_AI_CREDIT;
}

function usageOf(totals: Totals): Usage {
  return {
    costUsd: copilotCostUsd(totals),
    turns: totals.calls,
    inputTokens: totals.inputTokens,
    outputTokens: totals.outputTokens,
    cacheReadTokens: totals.cacheReadTokens,
    cacheWriteTokens: totals.cacheWriteTokens,
    planUtilization: null,
    raw: {
      aiCredits: totals.nanoAiu / 1e9,
      callsWithoutCredits: totals.callsWithoutCredits,
      premiumRequests: totals.premiumRequests,
      models: totals.models,
    },
  };
}

function apiUsageSince(before: Totals, now: Totals): ApiUsage {
  return {
    requests: now.calls - before.calls,
    inputTokens: now.inputTokens - before.inputTokens,
    outputTokens: now.outputTokens - before.outputTokens,
    cacheReadTokens: now.cacheReadTokens - before.cacheReadTokens,
    cacheWriteTokens: now.cacheWriteTokens - before.cacheWriteTokens,
  };
}

// --- Failures.

/** The failure a `session.error` means, with a sentence a person can act on. */
async function failureOf(
  data: Record<string, unknown>,
  organization: boolean,
  client: CopilotSdkClient | null,
): Promise<AgentFailure> {
  const said = str(data.message) ?? "";
  const toolMessage = said ? { toolMessage: said.slice(0, 2000) } : {};
  const type = str(data.errorType);
  const status = num(data.statusCode);
  if (type === "quota" || type === "rate_limit" || status === 429) {
    const resetsAt = await quotaReset(client);
    const whose = organization ? "The organization's Copilot" : "Your Copilot";
    return {
      kind: "usage-limit",
      message: resetsAt
        ? `${whose} is over its usage limit. It is free again at ${localTime(resetsAt)}; run the triage again after that.`
        : `${whose} is over its usage limit. Run the triage again later.`,
      ...toolMessage,
      ...(resetsAt ? { resetsAt } : {}),
    };
  }
  if (str(data.providerErrorCode) === "model_not_found" || status === 404) {
    return {
      kind: "unknown-model",
      message:
        "Copilot does not offer this model, or the account may not use it. Set another model, or auto.",
      ...toolMessage,
    };
  }
  return { ...failureOfMessage(said, organization), ...toolMessage };
}

/** The failure an error's text means. The runtime puts a refused token's 401 only in the text. */
function failureOfMessage(said: string, organization: boolean): AgentFailure {
  if (/\b401\b|token authentication failed|not created with authentication info/i.test(said)) {
    return organization
      ? {
          kind: "github",
          message:
            "Copilot refused the token of Sift's GitHub App for this repository's organization. The App needs the organization permission Copilot Requests: read, and the organization must allow Copilot requests from GitHub App installations.",
          toolMessage: said.slice(0, 2000),
        }
      : {
          kind: "not-signed-in",
          message:
            "Copilot refused the token in COPILOT_GITHUB_TOKEN. Set a token of an account with Copilot, and start Sift again.",
          toolMessage: said.slice(0, 2000),
        };
  }
  return {
    kind: "agent-error",
    message: "The Copilot runtime reported an error.",
    ...(said ? { toolMessage: said.slice(0, 2000) } : {}),
  };
}

/** When the first exhausted quota starts again, if the runtime says. */
async function quotaReset(client: CopilotSdkClient | null): Promise<string | null> {
  if (!client) return null;
  try {
    const quota = await Promise.race([
      client.rpc.account.getQuota({}),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 5_000).unref()),
    ]);
    if (!quota) return null;
    const times = Object.values(quota.quotaSnapshots)
      .filter((snapshot) => snapshot && (snapshot.remainingPercentage ?? 1) <= 0)
      .map((snapshot) => Date.parse(snapshot?.resetDate ?? ""))
      .filter(Number.isFinite);
    return times.length > 0 ? new Date(Math.min(...times)).toISOString() : null;
  } catch {
    return null;
  }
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
