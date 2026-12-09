// Git as Sift runs it for its own clones. Over HTTPS, with the person's token handed to each command in
// its environment: never in a clone's configuration, a remote address or a log.
// The person's own git configuration is not read.

import { execFile } from "node:child_process";

/** `timeout` and `too-much`: a command given a limit of time or of output went past it. */
export type GitErrorKind = "access" | "network" | "timeout" | "too-much" | "other";

export class GitError extends Error {
  override name = "GitError";
  readonly kind: GitErrorKind;
  /** What git printed, without anything Sift passed in. */
  readonly stderr: string;
  constructor(kind: GitErrorKind, message: string, stderr: string) {
    super(message);
    this.kind = kind;
    this.stderr = stderr;
  }
}

export interface GitOptions {
  /** The folder to run in: a bare clone or a worktree. */
  cwd: string;
  /** The person's GitHub token; null to run without one, as for a local test remote. */
  token?: string | null;
  /** The address the token is for, such as "https://github.com". */
  origin?: string;
  signal?: AbortSignal;
  /** Return the output as bytes. */
  binary?: boolean;
  /** More variables for this command's environment. */
  env?: Record<string, string>;
  /** Stop the command after this long; it then fails with kind `timeout`. */
  timeoutMs?: number;
  /** The most output to keep, in bytes; with more, the command is stopped and fails with kind `too-much`. */
  maxOutput?: number;
}

const PASSED = [
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "NO_PROXY",
];
const PASSED_LOWER = ["https_proxy", "http_proxy", "no_proxy", "SSL_CERT_FILE", "GIT_SSL_CAINFO"];
const MAX_OUTPUT = 512 * 1024 * 1024;

/** The environment of one git command. Exported for tests. */
export function gitEnv(
  token: string | null | undefined,
  origin = "https://github.com",
  from: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [...PASSED, ...PASSED_LOWER]) {
    const value = from[name];
    if (value !== undefined) env[name] = value;
  }
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    SSH_ASKPASS: "",
    LC_ALL: "C",
  });
  // Configuration given in the environment applies to this command only.
  const config: [string, string][] = [
    // No credential helper of the person's: the token below or nothing.
    ["credential.helper", ""],
    ["core.askPass", ""],
  ];
  if (token) {
    const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
    config.push([`http.${origin}/.extraheader`, `AUTHORIZATION: basic ${basic}`]);
  }
  env.GIT_CONFIG_COUNT = String(config.length);
  config.forEach(([key, value], i) => {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  });
  return env;
}

const ACCESS =
  /Authentication failed|could not read Username|Repository not found|returned error: 40[134]|terminal prompts disabled|Permission denied|access denied/i;
const NETWORK =
  /Could not resolve host|Failed to connect|Connection (refused|reset|timed out)|Operation timed out|unable to access|SSL/i;

export function git(args: string[], options: GitOptions & { binary: true }): Promise<Buffer>;
export function git(args: string[], options: GitOptions): Promise<string>;
export function git(args: string[], options: GitOptions): Promise<string | Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd: options.cwd,
        env: { ...gitEnv(options.token, options.origin), ...options.env },
        maxBuffer: options.maxOutput ?? MAX_OUTPUT,
        encoding: options.binary ? "buffer" : "utf8",
        signal: options.signal,
        ...(options.timeoutMs ? { timeout: options.timeoutMs, killSignal: "SIGKILL" } : {}),
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
          return;
        }
        const said = String(stderr).trim();
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          reject(
            new GitError("other", "Sift could not find the `git` command. Install git.", said),
          );
          return;
        }
        if (error.name === "AbortError") {
          reject(error);
          return;
        }
        const command = args.find((arg) => !arg.startsWith("-")) ?? "";
        if ((error as NodeJS.ErrnoException).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          reject(new GitError("too-much", `git ${command} printed more than Sift reads.`, said));
          return;
        }
        if (options.timeoutMs && error.killed) {
          reject(new GitError("timeout", `git ${command} took too long and was stopped.`, said));
          return;
        }
        const kind: GitErrorKind = ACCESS.test(said)
          ? "access"
          : NETWORK.test(said)
            ? "network"
            : "other";
        reject(new GitError(kind, `git ${command} failed: ${lastLine(said)}`, said));
      },
    );
  });
}

function lastLine(text: string): string {
  const lines = text.split("\n").filter((line) => line.trim() && !line.startsWith("hint:"));
  return lines.at(-1)?.replace(/^(fatal|error): /, "") ?? "no message";
}
