// What Sift needs from whatever runs the triage agent: a coding-agent
// command-line tool, or the model's API called from inside Sift.

import type { Boundary } from "./boundary.ts";
import type { ApiUsage } from "./key-proxy.ts";

export type ProviderName = "claude" | "copilot" | "claude-api";

/**
 * Why a run, or the check before it, ended without a result. Each kind has a
 * sentence a person can act on.
 * The kinds after `agent-error` are decided by the runner, not by a provider.
 */
export type AgentFailureKind =
  | "not-installed"
  | "too-old"
  | "not-signed-in"
  /** The deployment's API key was refused or is out of credit. */
  | "api-key"
  | "usage-limit"
  | "unknown-model"
  | "time-limit"
  | "stopped"
  | "agent-error"
  | "invalid-output"
  | "git"
  | "github";

export interface AgentFailure {
  kind: AgentFailureKind;
  /** What happened and what to do, in one or two sentences. */
  message: string;
  /** The tool's own message, when it printed one. */
  toolMessage?: string;
  /** When a usage limit resets, as an ISO time. */
  resetsAt?: string;
}

export type CheckResult =
  { ok: true; version: string; account: string | null } | { ok: false; failure: AgentFailure };

/**
 * What pays for the agent tool's model: the person's own login to the tool
 * (local mode), or an API key of the deployment (server mode). A key never
 * reaches the tool: it talks to a proxy in Sift that adds the key.
 */
export type AgentCredential = { kind: "login" } | { kind: "api-key"; key: string };

/** A command the agent may run: these words exactly, then any arguments. */
export interface AllowedCommand {
  /** Absolute path of the program. */
  program: string;
  /** Leading arguments, such as the script that the program runs. */
  args: string[];
}

/**
 * Sift's own tools for the agent, served by Sift over MCP for one run: the
 * agent tool connects to `url` with `headers` and may call `tools` by name.
 */
export interface ToolServer {
  /** The server's name in the tool's configuration; Claude Code calls a tool `mcp__<name>__<tool>`. */
  name: string;
  url: string;
  headers: Record<string, string>;
  /** The tools the agent may call. */
  tools: string[];
  /**
   * Where the agent tool asks, before each call of a file tool, whether the
   * call may run (a PreToolUse hook). Absent when the tool takes no hook.
   */
  fileToolCheck?: { url: string; headers: Record<string, string> };
}

/**
 * One of Sift's tools as a function, for a provider that runs the model's
 * loop inside the Sift process. `call` never throws: a refusal is an answer
 * the model reads, with `isError` set.
 */
export interface AgentTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  inputSchema: Record<string, unknown>;
  call(
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ text: string; isError: boolean }>;
}

/**
 * How a provider gives the agent Sift's tools: as MCP tools, as shell
 * commands, or as functions it calls itself, inside the Sift process.
 */
export type ToolMode = "mcp" | "commands" | "functions";

export interface SessionOptions {
  /** The agent's working directory: the checkout. */
  cwd: string;
  /** Folders the agent's file tools may read, besides `cwd`. */
  readDirs: string[];
  /** The one file the agent may write. Absolute. */
  writeFile: string;
  /** Sift's tools, for a provider whose `toolMode` is `mcp`. */
  toolServer?: ToolServer;
  /**
   * Commands it may run besides the tool's built-in read-only ones, for a
   * provider whose `toolMode` is `commands`. Each names a script in `readDirs`.
   */
  commands: AllowedCommand[];
  /**
   * Sift's tools, for a provider whose `toolMode` is `functions`: the only
   * things its model can do. Such a provider reads no folder and writes no
   * file but its log.
   */
  tools?: AgentTool[];
  /**
   * What the model is told before the first prompt, for a provider whose
   * `toolMode` is `functions`: the method first, then what this run adds.
   * It stays in force when the conversation is summarized.
   */
  system?: string[];
  /** Model name passed to the tool. Always set: the restrictions also make the tool ignore the person's own model setting. */
  model: string;
  /** Where to keep the tool's event stream, one file per round. Outside what the agent may read. */
  logDir: string;
  /**
   * Folders of the run for the tool's own files and its temporary ones, used
   * as its home folder when its credential does not live in the person's: the
   * tool's session transcripts hold the code it read.
   */
  home?: { dir: string; tmp: string };
  /** Stops the running round. The reason given to `abort` is reported back. */
  signal?: AbortSignal;
  /** Each event of the tool's output as it comes. */
  onEvent?: (event: AgentEvent) => void;
}

/** An event of the tool's output, sorted into the few kinds Sift looks at. */
export type AgentEvent =
  | { type: "started"; model: string | null; sessionId: string | null }
  | { type: "tool"; name: string; input: string }
  | { type: "text"; text: string }
  | { type: "usage-window"; status: string; resetsAt: string | null; utilization: number | null }
  | { type: "other"; raw: unknown };

export interface Usage {
  /** The tool's cost estimate at list prices, for the session so far. Not a charge on a subscription. */
  costUsd: number | null;
  turns: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  /** The share used of the plan's windows at the end of the round, 0 to 1, by window. */
  planUtilization: Record<string, number> | null;
  /** Whatever else the tool reported, as it reported it. */
  raw: Record<string, unknown> | null;
}

export interface RoundResult {
  sessionId: string;
  /** The model the tool reports having run; null when it did not say. */
  model: string | null;
  usage: Usage | null;
  /**
   * Token counts as the API itself reported them, to Sift's key proxy or to
   * a provider that calls the API; null when Sift saw none.
   */
  apiUsage: ApiUsage | null;
  /** Calls the tool refused, as "Tool: input". */
  denied: string[];
  durationMs: number;
  /** Null when the round finished; otherwise why not. */
  failure: AgentFailure | null;
  /** The agent's final message. */
  text: string | null;
}

export interface AgentSession {
  readonly id: string;
  /** Send a prompt. The first call starts the session; later calls resume it. One at a time. */
  send(prompt: string): Promise<RoundResult>;
}

export interface AgentProvider {
  readonly name: ProviderName;
  /** The tool's name as people know it. */
  readonly label: string;
  /** False until someone has run the provider against the real tool. */
  readonly tested: boolean;
  /** The model to use when the setting is empty. */
  readonly defaultModel: string;
  /** How the agent gets Sift's tools. */
  readonly toolMode: ToolMode;
  /**
   * What pays for the model. Never the key itself. "organization": an
   * organization's Copilot, through an installation of Sift's GitHub App.
   */
  readonly credential: AgentCredential["kind"] | "organization";
  /** What surrounds the tool's process: nothing, or a boundary of the operating system. */
  readonly boundary: Boundary;
  /** Installed, new enough, signed in. */
  check(): Promise<CheckResult>;
  session(options: SessionOptions): AgentSession;
}

/** Why a round was stopped from outside. Pass one of these to `AbortController.abort`. */
export type StopReason = "time-limit" | "stopped";
