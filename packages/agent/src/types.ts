// What Sift needs from a coding-agent command-line tool, whichever it is.

export type ProviderName = "claude" | "copilot";

/**
 * Why a run, or the check before it, ended without a result. Each kind has a
 * sentence a person can act on.
 * The kinds after `agent-error` are decided by the runner, not by a provider.
 */
export type AgentFailureKind =
  | "not-installed"
  | "too-old"
  | "not-signed-in"
  | "usage-limit"
  | "unknown-model"
  | "unsupported-platform"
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

/** A command the agent may run: these words exactly, then any arguments. */
export interface AllowedCommand {
  /** Absolute path of the program. */
  program: string;
  /** Leading arguments, such as the script that the program runs. */
  args: string[];
}

export interface SessionOptions {
  /** The agent's working directory: the checkout. */
  cwd: string;
  /** Folders the agent's file tools and commands may read, besides `cwd`. */
  readDirs: string[];
  /** Folders only commands need to read: git's own folder, the programs of `commands`. */
  commandReadDirs: string[];
  /**
   * Folders that nothing the agent runs may read, besides the home folder,
   * which is always closed. None may contain a folder of `readDirs` or
   * `commandReadDirs`: the sandbox then denies that folder too.
   */
  denyReadDirs: string[];
  /** The one file the agent may write. Absolute. */
  writeFile: string;
  /**
   * Commands it may run besides the tool's built-in read-only ones. Claude
   * Code allows a command only when the paths it names are in `cwd` or
   * `readDirs`, so a script must be in one of those folders.
   */
  commands: AllowedCommand[];
  /** Model name passed to the tool. Always set: the restrictions also make the tool ignore the person's own model setting. */
  model: string;
  /** Where to keep the tool's event stream, one file per round. Outside what the agent may read. */
  logDir: string;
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
  /** Installed, new enough, signed in. */
  check(): Promise<CheckResult>;
  session(options: SessionOptions): AgentSession;
}

/** Why a round was stopped from outside. Pass one of these to `AbortController.abort`. */
export type StopReason = "time-limit" | "stopped";
