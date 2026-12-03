// Starting the tool as a child process, reading its output line by line, and
// stopping it with everything it started.

import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { StopReason } from "./types.ts";

/** Names from the person's environment that a tool needs to run and find its own login. */
const PASSED = [
  "HOME",
  "PATH",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TERM",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
  "https_proxy",
  "http_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
  // Windows: the home folder, application data, and what programs need to start.
  "USERPROFILE",
  "USERNAME",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "SystemRoot",
  "SystemDrive",
  "ComSpec",
  "PATHEXT",
  "TEMP",
  "TMP",
];

/**
 * The environment of the agent tool and of every command it runs: what it
 * needs and nothing else, so no token in the person's shell reaches it.
 * Git reads no configuration of the person's and fetches nothing.
 */
export function minimalEnv(
  extra: readonly string[] = [],
  from: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [...PASSED, ...extra]) {
    const value = from[name];
    if (value !== undefined) env[name] = value;
  }
  return {
    ...env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    PYTHONDONTWRITEBYTECODE: "1",
  };
}

export interface Spawned {
  /** The exit code, or null when a signal ended it. */
  code: number | null;
  signal: NodeJS.Signals | null;
  /** Set when the process was stopped from outside. */
  stopped: StopReason | null;
  /** Set when the program could not be started at all, for example ENOENT. */
  startError: NodeJS.ErrnoException | null;
  stderr: string;
  durationMs: number;
}

export interface SpawnOptions {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin: string;
  /** Each line of standard output, as it comes. */
  onLine: (line: string) => void;
  /** Standard output goes here as it comes, and standard error next to it. */
  logFile: string;
  signal?: AbortSignal;
  /** How long to wait after SIGTERM before SIGKILL. */
  killAfterMs?: number;
}

const STDERR_KEPT = 64 * 1024;

/**
 * Run a command in its own process group. Stopping it, through `signal`,
 * stops the whole group, so nothing the tool started keeps running.
 */
export function spawnLogged(options: SpawnOptions): Promise<Spawned> {
  const started = Date.now();
  mkdirSync(join(options.logFile, ".."), { recursive: true });
  const log = createWriteStream(options.logFile, { flags: "a" });
  const errLog = createWriteStream(options.logFile.replace(/\.jsonl$/, "") + ".stderr.txt", {
    flags: "a",
  });

  return new Promise((resolve) => {
    let stopped: StopReason | null = null;
    let startError: NodeJS.ErrnoException | null = null;
    let stderr = "";
    let pending = "";
    let killTimer: NodeJS.Timeout | undefined;

    if (options.signal?.aborted) {
      log.end();
      errLog.end();
      resolve({
        code: null,
        signal: null,
        stopped: reasonOf(options.signal),
        startError: null,
        stderr: "",
        durationMs: 0,
      });
      return;
    }

    const child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: options.env,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const killGroup = (sig: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      if (process.platform === "win32") {
        // Windows has no process groups; taskkill stops the tree.
        spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
          windowsHide: true,
        }).on("error", () => {
          // Already gone, or taskkill is missing.
        });
        return;
      }
      try {
        process.kill(-child.pid, sig);
      } catch {
        // Already gone.
      }
    };
    const onAbort = () => {
      stopped = reasonOf(options.signal);
      killGroup("SIGTERM");
      killTimer = setTimeout(() => killGroup("SIGKILL"), options.killAfterMs ?? 5000);
      killTimer.unref();
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      log.write(chunk);
      pending += chunk;
      let newline = pending.indexOf("\n");
      while (newline >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line.trim()) options.onLine(line);
        newline = pending.indexOf("\n");
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      errLog.write(chunk);
      if (stderr.length < STDERR_KEPT) stderr += chunk;
    });
    child.stdin.on("error", () => {
      // The tool may exit before reading its input.
    });
    child.stdin.end(options.stdin);
    child.on("error", (error: NodeJS.ErrnoException) => {
      startError = error;
    });
    child.on("close", (code, signal) => {
      options.signal?.removeEventListener("abort", onAbort);
      if (pending.trim()) options.onLine(pending);
      // Anything the tool left behind in its group goes too.
      if (stopped) killGroup("SIGKILL");
      clearTimeout(killTimer);
      log.end();
      errLog.end();
      resolve({
        code,
        signal,
        stopped,
        startError,
        stderr: stderr.slice(0, STDERR_KEPT),
        durationMs: Date.now() - started,
      });
    });
  });
}

function reasonOf(signal: AbortSignal | undefined): StopReason {
  return signal?.reason === "time-limit" ? "time-limit" : "stopped";
}

/** Run a short command and collect what it prints. Never throws. */
export function capture(
  command: string,
  args: string[],
  env: Record<string, string>,
  timeoutMs = 20_000,
): Promise<{ code: number | null; stdout: string; stderr: string; startError: string | null }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let startError: string | null = null;
    const child = spawn(command, args, {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs,
      windowsHide: true,
    });
    child.stdout.setEncoding("utf8").on("data", (d: string) => (stdout += d));
    child.stderr.setEncoding("utf8").on("data", (d: string) => (stderr += d));
    child.on("error", (error: NodeJS.ErrnoException) => {
      startError = error.code ?? error.message;
    });
    child.on("close", (code) => resolve({ code, stdout, stderr, startError }));
  });
}

/** Parse one line of a JSON-lines stream; null for anything else. */
export function parseLine(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Compare dotted version numbers: negative when a < b. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** The common sentences for a stop from outside. */
export function stopFailure(reason: StopReason) {
  return reason === "time-limit"
    ? { kind: "time-limit" as const, message: "The run reached its time limit and was stopped." }
    : { kind: "stopped" as const, message: "The run was stopped." };
}
