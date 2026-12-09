// Claude Code in non-interactive mode, with the restrictions of
// docs/architecture.md, section 7 (Security). Change a flag or a setting here only after testing the
// restrictions again against the real tool.

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { checkApiKey, keyFailure } from "./api-key.ts";
import { noBoundary, runGrants, type Boundary } from "./boundary.ts";
import { startKeyProxy, type KeyProxy, type ProxyReport } from "./key-proxy.ts";
import {
  capture,
  compareVersions,
  minimalEnv,
  parseLine,
  spawnLogged,
  stopFailure,
} from "./process.ts";
import type {
  AgentCredential,
  AgentEvent,
  AgentFailure,
  AgentProvider,
  AgentSession,
  CheckResult,
  RoundResult,
  SessionOptions,
  Usage,
} from "./types.ts";

/** The newest version any flag below needs. Only 2.1.332 was tested. */
export const CLAUDE_MIN_VERSION = "2.1.314";
/** The model used when the setting names none: fast and cheap enough to triage every pull request. */
export const CLAUDE_DEFAULT_MODEL = "claude-haiku-5-5";

export interface ClaudeOptions {
  /** The program to start; a stand-in in tests. */
  command?: string;
  /** The environment to take the passed names from. */
  env?: NodeJS.ProcessEnv;
  /** What pays for the model: the person's login by default. */
  credential?: AgentCredential;
  /** The Anthropic API's address, for the key's check and proxy. Tests point it at a stand-in. */
  apiUpstream?: string;
  /** For the key's check; tests pass a stand-in. */
  fetch?: typeof fetch;
  /** What surrounds each round's process; nothing by default. */
  boundary?: Boundary;
}

/** Names besides the minimal ones: where Claude Code keeps its login, if the person moved it. */
const CLAUDE_ENV = ["CLAUDE_CONFIG_DIR"];

/**
 * Customisations of the person's that a run leaves out. --restricted already
 * ignores the checkout's CLAUDE.md, skills, agents and settings files; these
 * also leave out the person's own instruction files and memory.
 */
const CLAUDE_QUIET = {
  CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
  CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
};

export function claudeProvider(options: ClaudeOptions = {}): AgentProvider {
  const command = options.command ?? "claude";
  const credential = options.credential ?? { kind: "login" };
  const boundary = options.boundary ?? noBoundary;
  const upstream = options.apiUpstream ? { upstream: options.apiUpstream } : {};
  const env: Record<string, string> = {
    ...minimalEnv(CLAUDE_ENV, options.env ?? process.env),
    ...CLAUDE_QUIET,
  };

  /**
   * Start one round of the tool. The only place a round's process starts, so
   * that whatever must surround the agent can be put around it here.
   */
  const startRound = async (
    session: SessionOptions,
    args: string[],
    prompt: string,
    logFile: string,
    onLine: (line: string) => void,
  ) => {
    let proxy: KeyProxy | null = null;
    let roundEnv = env;
    if (credential.kind === "api-key") {
      // The tool gets a secret valid for this round, never the key.
      proxy = await startKeyProxy({ key: credential.key, ...upstream });
      roundEnv = { ...env, ANTHROPIC_BASE_URL: proxy.url, ANTHROPIC_API_KEY: proxy.secret };
    }
    if (session.home) {
      // The tool's own files, its transcripts among them, stay in the run's folder.
      roundEnv = {
        ...roundEnv,
        HOME: session.home.dir,
        TMPDIR: session.home.tmp,
        CLAUDE_CONFIG_DIR: join(session.home.dir, ".claude"),
      };
    }
    // Inside the boundary: the run's folders, Sift's tool server and the key proxy.
    const start = boundary.wrap(command, args, runGrants(session, proxy ? [proxy.url] : []));
    try {
      const spawned = await spawnLogged({
        ...start,
        cwd: session.cwd,
        env: roundEnv,
        stdin: prompt,
        logFile,
        signal: session.signal,
        onLine,
      });
      return { spawned, proxied: proxy ? await proxy.close() : null };
    } catch (error) {
      await proxy?.close();
      throw error;
    }
  };

  return {
    name: "claude",
    label: "Claude Code",
    tested: true,
    defaultModel: CLAUDE_DEFAULT_MODEL,
    toolMode: "mcp",
    credential: credential.kind,
    boundary,

    async check(): Promise<CheckResult> {
      const version = await capture(command, ["--version"], env);
      if (version.startError === "ENOENT") {
        return failed(
          "not-installed",
          "Claude Code is not installed: Sift could not find the `claude` command. Install it, sign in, and try again.",
        );
      }
      const found = /(\d+\.\d+\.\d+)/.exec(version.stdout)?.[1];
      if (version.code !== 0 || !found) {
        return failed(
          "agent-error",
          "Claude Code did not start. Run `claude --version` to see why.",
          (version.stderr || version.stdout).trim() || undefined,
        );
      }
      if (compareVersions(found, CLAUDE_MIN_VERSION) < 0) {
        return failed(
          "too-old",
          `Claude Code ${found} is too old; Sift needs ${CLAUDE_MIN_VERSION} or newer. Run \`claude update\` and try again.`,
        );
      }
      if (credential.kind === "api-key") {
        // `claude auth status` reports any key as signed in; the API says whether it takes it.
        const refused = await checkApiKey(credential.key, {
          ...upstream,
          ...(options.fetch ? { fetch: options.fetch } : {}),
        });
        if (refused) return { ok: false, failure: refused };
        return { ok: true, version: found, account: "API key" };
      }
      const status = await capture(command, ["auth", "status"], env);
      // Pretty-printed JSON; exit 1 when signed out.
      const parsed = parseLine(status.stdout);
      if (parsed?.loggedIn !== true) {
        return failed(
          "not-signed-in",
          "Claude Code is not signed in. Run `claude`, sign in with /login, and try again.",
        );
      }
      const account = [parsed.authMethod, parsed.subscriptionType].filter(Boolean).join(" ");
      return { ok: true, version: found, account: account || null };
    },

    session(session: SessionOptions): AgentSession {
      const id = randomUUID();
      let round = 0;
      return {
        id,
        async send(prompt) {
          const args = claudeArgs(session, id, round > 0);
          const logFile = join(session.logDir, `round-${round}.jsonl`);
          round++;
          const events: Record<string, unknown>[] = [];
          const { spawned, proxied } = await startRound(session, args, prompt, logFile, (line) => {
            const event = parseLine(line);
            if (!event) return;
            events.push(event);
            for (const sorted of sortEvent(event)) session.onEvent?.(sorted);
          });
          const report = readClaudeEvents(events);
          let failure = report.failure;
          const ofKey = failure || !report.ended ? keyFailureSeen(proxied) : null;
          if (spawned.stopped) failure = stopFailure(spawned.stopped);
          else if (ofKey)
            failure = {
              ...ofKey,
              ...(failure?.toolMessage ? { toolMessage: failure.toolMessage } : {}),
            };
          else if (spawned.startError?.code === "ENOENT") {
            failure = {
              kind: "not-installed",
              message: "Claude Code is not installed: Sift could not find the `claude` command.",
            };
          } else if (!report.ended) {
            const said = spawned.stderr.trim().split("\n").slice(-5).join("\n");
            failure = {
              kind: "agent-error",
              message: `Claude Code ended without a result (exit ${spawned.code ?? spawned.signal}).`,
              ...(said ? { toolMessage: said } : {}),
            };
          }
          return {
            sessionId: report.sessionId ?? id,
            model: report.model,
            usage: report.usage,
            apiUsage: proxied?.usage ?? null,
            denied: report.denied,
            durationMs: spawned.durationMs,
            failure,
            text: report.text,
          } satisfies RoundResult;
        },
      };
    },
  };
}

/**
 * A failure of the key in the API's last error of a round. Earlier errors are
 * not read: Claude Code retries a rate limit by itself, so one it got past
 * says nothing about why the round ended.
 */
function keyFailureSeen(report: ProxyReport | null): AgentFailure | null {
  const last = report?.errors.at(-1);
  return last ? keyFailure(last) : null;
}

function failed(
  kind: AgentFailure["kind"],
  message: string,
  toolMessage?: string,
): { ok: false; failure: AgentFailure } {
  return { ok: false, failure: { kind, message, ...(toolMessage ? { toolMessage } : {}) } };
}

/** The built-in tools the agent gets: reading, searching, and writing its one file. No shell. */
export const CLAUDE_FILE_TOOLS = ["Read", "Grep", "Glob", "Write", "Edit"];

/** The restricting flags, with the run's folders and Sift's tool server filled in. */
export function claudeArgs(options: SessionOptions, sessionId: string, resume: boolean): string[] {
  const server = options.toolServer;
  const settings: Record<string, unknown> = {
    permissions: {
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
    },
  };
  if (server?.fileToolCheck) {
    // Sift checks the real path of every file tool call before it runs.
    settings.hooks = {
      PreToolUse: [
        {
          matcher: CLAUDE_FILE_TOOLS.join("|"),
          hooks: [
            {
              type: "http",
              url: server.fileToolCheck.url,
              headers: server.fileToolCheck.headers,
              timeout: 30,
            },
          ],
        },
      ],
    };
  }
  const allow = [
    // "//" starts an absolute path in a permission rule.
    `Edit(/${options.writeFile})`,
    ...(server ? server.tools.map((tool) => `mcp__${server.name}__${tool}`) : []),
  ];
  const mcp = server
    ? {
        mcpServers: {
          [server.name]: { type: "http", url: server.url, headers: server.headers },
        },
      }
    : { mcpServers: {} };
  return [
    "-p",
    resume ? "--resume" : "--session-id",
    sessionId,
    // Not --safe-mode: it also turns off servers given with --mcp-config, and hooks.
    "--restricted",
    "--strict-mcp-config",
    "--mcp-config",
    JSON.stringify(mcp),
    "--disable-slash-commands",
    "--no-chrome",
    "--permission-mode",
    "dontAsk",
    "--permission-prompts",
    "none",
    "--tools",
    CLAUDE_FILE_TOOLS.join(","),
    "--allowedTools",
    ...allow,
    ...options.readDirs.flatMap((dir) => ["--add-dir", dir]),
    "--settings",
    JSON.stringify(settings),
    "--output-format",
    "stream-json",
    "--verbose",
    "--model",
    options.model,
  ];
}

function sortEvent(event: Record<string, unknown>): AgentEvent[] {
  if (event.type === "system" && event.subtype === "init") {
    return [
      {
        type: "started",
        model: str(event.model),
        sessionId: str(event.session_id),
      },
    ];
  }
  if (event.type === "rate_limit_event") {
    const info = obj(event.rate_limit_info);
    const windows = obj(info?.unifiedWindows);
    const kind = str(info?.rateLimitType);
    const window = kind ? obj(windows?.[kind]) : null;
    return [
      {
        type: "usage-window",
        status: str(info?.status) ?? "unknown",
        resetsAt: isoFromSeconds(info?.resetsAt),
        utilization: num(window?.utilization),
      },
    ];
  }
  if (event.type === "assistant") {
    const content = obj(event.message)?.content;
    if (!Array.isArray(content)) return [];
    const out: AgentEvent[] = [];
    for (const part of content) {
      const item = obj(part);
      if (item?.type === "tool_use") {
        out.push({ type: "tool", name: str(item.name) ?? "?", input: describeInput(item.input) });
      } else if (item?.type === "text" && typeof item.text === "string") {
        out.push({ type: "text", text: item.text });
      }
    }
    return out;
  }
  return [{ type: "other", raw: event }];
}

function describeInput(input: unknown): string {
  const value = obj(input);
  if (!value) return "";
  for (const key of ["command", "file_path", "path", "pattern"]) {
    if (typeof value[key] === "string") return value[key];
  }
  return JSON.stringify(value);
}

export interface ClaudeReport {
  sessionId: string | null;
  model: string | null;
  /** A result event came. Without one the tool was stopped or crashed. */
  ended: boolean;
  failure: AgentFailure | null;
  usage: Usage | null;
  denied: string[];
  text: string | null;
}

/** Read what a round reported: the first event names the model, the last holds the result. */
export function readClaudeEvents(events: Record<string, unknown>[]): ClaudeReport {
  const init = events.find((e) => e.type === "system" && e.subtype === "init");
  const result = events.filter((e) => e.type === "result").at(-1);
  const limits = events
    .filter((e) => e.type === "rate_limit_event")
    .map((e) => obj(e.rate_limit_info));
  const apiError = events.find((e) => e.type === "assistant" && typeof e.error === "string");
  const lastLimit = limits.at(-1) ?? null;

  const usage: Usage | null = result
    ? {
        costUsd: num(result.total_cost_usd),
        turns: num(result.num_turns),
        inputTokens: num(obj(result.usage)?.input_tokens),
        outputTokens: num(obj(result.usage)?.output_tokens),
        cacheReadTokens: num(obj(result.usage)?.cache_read_input_tokens),
        cacheWriteTokens: num(obj(result.usage)?.cache_creation_input_tokens),
        planUtilization: utilization(lastLimit),
        raw: {
          durationMs: result.duration_ms ?? null,
          durationApiMs: result.duration_api_ms ?? null,
          modelUsage: result.modelUsage ?? null,
        },
      }
    : null;

  const denied = (Array.isArray(result?.permission_denials) ? result.permission_denials : []).map(
    (d: unknown) => {
      const denial = obj(d);
      return `${str(denial?.tool_name) ?? "?"}: ${describeInput(denial?.tool_input)}`;
    },
  );

  let failure: AgentFailure | null = null;
  if (result && result.is_error === true) {
    const said = str(result.result) ?? "";
    const code = str(apiError?.error);
    const toolMessage = said || undefined;
    if (code === "authentication_failed" || /not logged in/i.test(said)) {
      failure = {
        kind: "not-signed-in",
        message: "Claude Code is not signed in. Run `claude`, sign in with /login, and try again.",
        toolMessage,
      };
    } else if (
      result.api_error === "usage_limit_reached" ||
      apiError?.api_error === "usage_limit_reached" ||
      (code === "rate_limit" && lastLimit?.status === "rejected")
    ) {
      const params = obj(obj(apiError?.api_error_params)?.rate_limit_info);
      const resetsAt = isoFromSeconds(lastLimit?.resetsAt ?? params?.resetsAt);
      failure = {
        kind: "usage-limit",
        message: resetsAt
          ? `Your Claude usage limit is reached. It resets at ${localTime(resetsAt)}; try again after that.`
          : "Your Claude usage limit is reached. Try again when it resets.",
        toolMessage,
        ...(resetsAt ? { resetsAt } : {}),
      };
    } else if (code === "model_not_found") {
      failure = {
        kind: "unknown-model",
        message:
          "Claude Code cannot use this model. Set agent.model in config.json to a model your plan offers, or pass --model.",
        toolMessage,
      };
    } else {
      failure = {
        kind: "agent-error",
        message: "Claude Code reported an error.",
        toolMessage,
      };
    }
  }

  return {
    sessionId: str(init?.session_id) ?? str(result?.session_id),
    model: str(init?.model),
    ended: result !== undefined,
    failure,
    usage,
    denied,
    text: result && result.is_error !== true ? str(result.result) : null,
  };
}

function utilization(info: Record<string, unknown> | null): Record<string, number> | null {
  const windows = obj(info?.unifiedWindows);
  if (!windows) return null;
  const out: Record<string, number> = {};
  for (const [name, value] of Object.entries(windows)) {
    const share = num(obj(value)?.utilization);
    if (share !== null) out[name] = share;
  }
  return out;
}

/** A reset time as the person's clock shows it. */
export function localTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function isoFromSeconds(value: unknown): string | null {
  const seconds = num(value);
  return seconds === null ? null : new Date(seconds * 1000).toISOString();
}

function obj(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
