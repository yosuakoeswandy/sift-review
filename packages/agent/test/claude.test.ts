// The Claude Code provider against a stand-in for the `claude` command. The
// stand-in records how it was started and replays event streams that the
// real tool printed (test/recordings, see README.md there).

import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { claudeProvider, type AgentEvent, type SessionOptions } from "../src/index.ts";
import { apiError, startFakeApi, streamedMessage, type FakeApi } from "./fake-api.ts";

const RECORDINGS = fileURLToPath(new URL("./recordings/", import.meta.url));

interface Scenario {
  version?: string;
  loggedIn?: boolean;
  /** A file of test/recordings to print for a run. */
  recording?: string;
  exit?: number;
  stderr?: string;
  /** Start a grandchild and wait to be stopped. */
  hang?: boolean;
  /** Before printing, send requests to the API (one for true) with the key and address it was given. */
  callApi?: boolean | number;
}

interface Call {
  args: string[];
  env: Record<string, string>;
  cwd: string;
  stdin: string;
}

const STAND_IN = `#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
const dir = path.dirname(new URL(import.meta.url).pathname);
const scenario = JSON.parse(fs.readFileSync(path.join(dir, "scenario.json"), "utf8"));
const args = process.argv.slice(2);
const stdin = args[0] === "-p" ? fs.readFileSync(0, "utf8") : "";
fs.appendFileSync(path.join(dir, "calls.jsonl"),
  JSON.stringify({ args, env: process.env, cwd: process.cwd(), stdin }) + "\\n");
if (args[0] === "--version") {
  console.log((scenario.version ?? "2.1.332") + " (Claude Code)");
  process.exit(0);
}
if (args[0] === "auth") {
  const loggedIn = scenario.loggedIn ?? true;
  console.log(JSON.stringify({ loggedIn, authMethod: loggedIn ? "claude.ai" : "none", subscriptionType: "max" }, null, 2));
  process.exit(loggedIn ? 0 : 1);
}
if (scenario.hang) {
  const child = spawn("sleep", ["300"], { stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "grandchild.pid"), String(child.pid));
  console.log(JSON.stringify({ type: "system", subtype: "init", model: "claude-opus-5-5", session_id: "s" }));
  setInterval(() => {}, 1000);
} else {
  for (let i = 0; i < Number(scenario.callApi ?? 0); i++) {
    const answer = await fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", {
      method: "POST",
      headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "content-type": "application/json" },
      body: "{}",
    });
    fs.writeFileSync(path.join(dir, "api-answer.txt"), answer.status + " " + (await answer.text()));
  }
  if (scenario.stderr) process.stderr.write(scenario.stderr);
  if (scenario.recording) process.stdout.write(fs.readFileSync(scenario.recording, "utf8"));
  process.exitCode = scenario.exit ?? 0;
}
`;

let dir: string;
let bin: string;

function setScenario(scenario: Scenario): void {
  const withPath = scenario.recording
    ? { ...scenario, recording: join(RECORDINGS, scenario.recording) }
    : scenario;
  writeFileSync(join(dir, "scenario.json"), JSON.stringify(withPath));
}

function calls(): Call[] {
  try {
    return readFileSync(join(dir, "calls.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Call);
  } catch {
    return [];
  }
}

const PERSON_ENV = {
  PATH: process.env.PATH ?? "",
  HOME: "/home/someone",
  USER: "someone",
  GITHUB_TOKEN: "ghp_secret_from_shell",
  GH_TOKEN: "gho_secret_from_shell",
  ANTHROPIC_API_KEY: "sk-ant-from-shell",
  AWS_SECRET_ACCESS_KEY: "aws-secret",
  NODE_OPTIONS: "--require /tmp/evil.js",
  GIT_CONFIG_GLOBAL: "/home/someone/.gitconfig",
};

function options(over: Partial<SessionOptions> = {}): SessionOptions {
  const run = join(dir, "run");
  return {
    cwd: join(run, "checkout"),
    readDirs: [join(run, "input"), join(run, "out"), join(run, "skill")],
    writeFile: join(run, "out", "sift-triage.json"),
    toolServer: {
      name: "sift",
      url: "http://127.0.0.1:4100/mcp",
      headers: { Authorization: "Bearer run-secret" },
      tools: ["validate", "annotate", "git"],
      fileToolCheck: {
        url: "http://127.0.0.1:4100/hook",
        headers: { Authorization: "Bearer run-secret" },
      },
    },
    commands: [],
    model: "claude-opus-5-5",
    logDir: join(run, "log"),
    ...over,
  };
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sift-claude-")));
  bin = join(dir, "claude");
  writeFileSync(bin, STAND_IN);
  chmodSync(bin, 0o755);
  mkdirSync(join(dir, "run", "checkout"), { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const provider = () => claudeProvider({ command: bin, env: PERSON_ENV });

describe("starting a round", () => {
  it("passes the restricting flags, the file tools and Sift's tool server", async () => {
    setScenario({ recording: "success-round-0.jsonl" });
    const opts = options();
    const session = provider().session(opts);
    await session.send("Triage it.");

    const [call] = calls();
    expect(call?.stdin).toBe("Triage it.");
    expect(call?.cwd).toBe(opts.cwd);
    const args = call?.args ?? [];
    expect(args.slice(0, 3)).toEqual(["-p", "--session-id", session.id]);
    for (const flag of [
      "--restricted",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-chrome",
      "--verbose",
    ]) {
      expect(args).toContain(flag);
    }
    // --safe-mode turns off the servers of --mcp-config and every hook.
    expect(args).not.toContain("--safe-mode");
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    expect(after("--permission-mode")).toBe("dontAsk");
    expect(after("--permission-prompts")).toBe("none");
    // No shell: file tools only.
    expect(after("--tools")).toBe("Read,Grep,Glob,Write,Edit");
    expect(after("--output-format")).toBe("stream-json");
    expect(after("--model")).toBe("claude-opus-5-5");

    // The allow rules: the output file and Sift's tools by name, nothing else.
    const start = args.indexOf("--allowedTools") + 1;
    const rules = args.slice(start, args.indexOf("--add-dir"));
    expect(rules).toEqual([
      `Edit(/${opts.writeFile})`,
      "mcp__sift__validate",
      "mcp__sift__annotate",
      "mcp__sift__git",
    ]);
    expect(rules[0]).toMatch(/^Edit\(\/\/[^/]/);
    expect(args.some((arg) => arg.startsWith("Bash"))).toBe(false);

    const added = args.flatMap((arg, i) => (arg === "--add-dir" ? [args[i + 1]] : []));
    expect(added).toEqual(opts.readDirs);

    expect(JSON.parse(after("--mcp-config") ?? "{}")).toEqual({
      mcpServers: {
        sift: {
          type: "http",
          url: "http://127.0.0.1:4100/mcp",
          headers: { Authorization: "Bearer run-secret" },
        },
      },
    });

    const settings = JSON.parse(after("--settings") ?? "{}");
    expect(settings.permissions).toEqual({
      blockReadsOutsideWorkingDirectories: true,
      blockWritesOutsideWorkingDirectories: true,
    });
    expect(settings.sandbox).toBeUndefined();
    expect(settings.hooks).toEqual({
      PreToolUse: [
        {
          matcher: "Read|Grep|Glob|Write|Edit",
          hooks: [
            {
              type: "http",
              url: "http://127.0.0.1:4100/hook",
              headers: { Authorization: "Bearer run-secret" },
              timeout: 30,
            },
          ],
        },
      ],
    });
  });

  it("starts without a tool server or hook when given none", async () => {
    setScenario({ recording: "success-round-0.jsonl" });
    const { toolServer: _, ...rest } = options();
    await provider().session(rest).send("x");
    const args = calls()[0]?.args ?? [];
    const after = (flag: string) => args[args.indexOf(flag) + 1];
    expect(JSON.parse(after("--mcp-config") ?? "")).toEqual({ mcpServers: {} });
    expect(JSON.parse(after("--settings") ?? "").hooks).toBeUndefined();
    const start = args.indexOf("--allowedTools") + 1;
    expect(args.slice(start, args.indexOf("--add-dir"))).toEqual([`Edit(/${rest.writeFile})`]);
  });

  it("gives the tool no token and none of the person's configuration", async () => {
    setScenario({ recording: "success-round-0.jsonl" });
    await provider().session(options()).send("x");
    const env = calls()[0]?.env ?? {};
    const text = JSON.stringify(env);
    for (const secret of ["ghp_secret", "gho_secret", "sk-ant", "aws-secret", "evil.js"]) {
      expect(text).not.toContain(secret);
    }
    expect(env).toMatchObject({
      HOME: "/home/someone",
      CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_NO_LAZY_FETCH: "1",
      GIT_TERMINAL_PROMPT: "0",
    });
    // Only these names, plus what the operating system adds to every process.
    const allowed = new Set([
      ...["HOME", "PATH", "USER", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM"],
      ...["GIT_NO_LAZY_FETCH", "GIT_TERMINAL_PROMPT", "PYTHONDONTWRITEBYTECODE"],
      ...["CLAUDE_CODE_DISABLE_CLAUDE_MDS", "CLAUDE_CODE_DISABLE_AUTO_MEMORY"],
      ...["__CF_USER_TEXT_ENCODING", "PWD", "SHLVL", "_", "OLDPWD"],
    ]);
    expect(Object.keys(env).filter((name) => !allowed.has(name))).toEqual([]);
  });

  it("resumes the same session for a repair", async () => {
    setScenario({ recording: "success-round-0.jsonl" });
    const session = provider().session(options());
    await session.send("first");
    setScenario({ recording: "success-round-1.jsonl" });
    const result = await session.send("fix it");
    const [first, second] = calls();
    expect(first?.args.slice(1, 3)).toEqual(["--session-id", session.id]);
    expect(second?.args.slice(1, 3)).toEqual(["--resume", session.id]);
    expect(second?.stdin).toBe("fix it");
    expect(result.failure).toBeNull();
  });

  it("reads the model, usage and events of a finished round", async () => {
    setScenario({ recording: "success-round-0.jsonl" });
    const events: AgentEvent[] = [];
    const result = await provider()
      .session(options({ onEvent: (e) => events.push(e) }))
      .send("x");
    expect(result.failure).toBeNull();
    expect(result.model).toBe("claude-sonnet-5-5");
    expect(result.usage).toMatchObject({
      costUsd: expect.closeTo(0.324, 3),
      turns: 11,
      outputTokens: 13242,
      planUtilization: { five_hour: 0.17, seven_day: 0.09 },
    });
    expect(result.denied).toEqual([]);
    expect(result.text).toMatch(/^I've written the triage/);
    expect(events[0]).toMatchObject({ type: "started", model: "claude-sonnet-5-5" });
    expect(events.filter((e) => e.type === "tool").map((e) => e.type === "tool" && e.name)).toEqual(
      ["Read", "Read", "Read"],
    );
    expect(events.some((e) => e.type === "usage-window")).toBe(true);
    // The stream is kept for the run's log.
    expect(readFileSync(join(dir, "run", "log", "round-0.jsonl"), "utf8")).toBe(
      readFileSync(join(RECORDINGS, "success-round-0.jsonl"), "utf8"),
    );
  });
});

describe("failures, from the tool's real output", () => {
  it("not signed in", async () => {
    setScenario({ recording: "not-signed-in.jsonl", exit: 1 });
    const result = await provider().session(options()).send("x");
    expect(result.failure).toMatchObject({
      kind: "not-signed-in",
      toolMessage: "Not logged in · Please run /login",
    });
    expect(result.failure?.message).toMatch(/\/login/);
  });

  it("a usage limit, with the time it resets", async () => {
    setScenario({ recording: "usage-limit.jsonl", exit: 1 });
    const result = await provider().session(options()).send("x");
    expect(result.failure).toMatchObject({
      kind: "usage-limit",
      resetsAt: new Date(1796191536 * 1000).toISOString(),
      toolMessage: expect.stringMatching(/5-hour limit/),
    });
    expect(result.failure?.message).toMatch(/resets at/);
  });

  it("an unknown model", async () => {
    setScenario({ recording: "unknown-model.jsonl", exit: 1 });
    const result = await provider()
      .session(options({ model: "claude-nonexistent-9" }))
      .send("x");
    expect(result.failure).toMatchObject({
      kind: "unknown-model",
      toolMessage: expect.stringMatching(/claude-nonexistent-9/),
    });
    expect(result.failure?.message).toMatch(/agent\.model/);
  });

  it("an end without a result, with what the tool printed", async () => {
    setScenario({ exit: 3, stderr: "something broke\n" });
    const result = await provider().session(options()).send("x");
    expect(result.failure).toMatchObject({
      kind: "agent-error",
      toolMessage: "something broke",
    });
  });

  it("a time limit stops the tool and everything it started", async () => {
    setScenario({ hang: true });
    const controller = new AbortController();
    const session = provider().session(options({ signal: controller.signal }));
    const pending = session.send("x");
    const pidFile = join(dir, "grandchild.pid");
    await waitFor(() => {
      try {
        return readFileSync(pidFile, "utf8").length > 0;
      } catch {
        return false;
      }
    });
    controller.abort("time-limit");
    const result = await pending;
    expect(result.failure?.kind).toBe("time-limit");
    const pid = Number(readFileSync(pidFile, "utf8"));
    await waitFor(() => !alive(pid));
    expect(alive(pid)).toBe(false);
  });

  it("a stop", async () => {
    setScenario({ hang: true });
    const controller = new AbortController();
    const pending = provider()
      .session(options({ signal: controller.signal }))
      .send("x");
    setTimeout(() => controller.abort("stopped"), 200);
    expect((await pending).failure?.kind).toBe("stopped");
  });
});

describe("the check before a run", () => {
  it("passes for a new enough tool that is signed in", async () => {
    setScenario({});
    expect(await provider().check()).toEqual({
      ok: true,
      version: "2.1.332",
      account: "claude.ai max",
    });
    expect(calls().map((c) => c.args)).toEqual([["--version"], ["auth", "status"]]);
  });

  it("finds a tool that is too old", async () => {
    setScenario({ version: "2.1.200" });
    const result = await provider().check();
    expect(result).toMatchObject({ ok: false, failure: { kind: "too-old" } });
    expect(!result.ok && result.failure.message).toMatch(/2\.1\.200.*2\.1\.314/);
  });

  it("finds a tool that is not signed in", async () => {
    setScenario({ loggedIn: false });
    expect(await provider().check()).toMatchObject({
      ok: false,
      failure: { kind: "not-signed-in" },
    });
  });

  it("finds a tool that is not installed", async () => {
    const missing = claudeProvider({ command: join(dir, "no-such-claude"), env: PERSON_ENV });
    expect(await missing.check()).toMatchObject({ ok: false, failure: { kind: "not-installed" } });
  });
});

async function waitFor(condition: () => boolean, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > until) throw new Error("Timed out waiting.");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe("with the deployment's API key", () => {
  const KEY = "sk-ant-api03-the-deployments-key";
  let api: FakeApi;

  beforeEach(async () => {
    api = await startFakeApi(() =>
      streamedMessage({ input: 10, cacheWrite: 200, cacheRead: 3000, output: 40 }),
    );
  });

  afterEach(async () => {
    await api.close();
  });

  const keyed = () =>
    claudeProvider({
      command: bin,
      env: PERSON_ENV,
      credential: { kind: "api-key", key: KEY },
      apiUpstream: api.url,
    });

  it("gives the tool a run secret and the proxy's address, never the key", async () => {
    setScenario({ recording: "success-round-0.jsonl", callApi: true });
    const provider = keyed();
    expect(provider.credential).toBe("api-key");
    const opts = options();
    const result = await provider.session(opts).send("Triage it.");

    const [call] = calls();
    expect(call?.env.ANTHROPIC_API_KEY).toMatch(/^sift-run-/);
    expect(call?.env.ANTHROPIC_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(JSON.stringify(call)).not.toContain(KEY);
    // The request reached the API with the real key.
    expect(readFileSync(join(dir, "api-answer.txt"), "utf8")).toMatch(/^200 /);
    expect(api.seen[0]?.headers["x-api-key"]).toBe(KEY);
    expect(result.failure).toBeNull();
    expect(result.apiUsage).toEqual({
      requests: 1,
      inputTokens: 10,
      outputTokens: 40,
      cacheReadTokens: 3000,
      cacheWriteTokens: 200,
    });
    // Nothing the round wrote holds the key.
    const { readdirSync } = await import("node:fs");
    for (const file of readdirSync(opts.logDir)) {
      expect(readFileSync(join(opts.logDir, file), "utf8")).not.toContain(KEY);
    }
  });

  it("reads a refused key as the key's failure", async () => {
    api.answer = () => apiError(401, "authentication_error", "invalid x-api-key");
    setScenario({ recording: "not-signed-in.jsonl", callApi: true, exit: 1 });
    const result = await keyed().session(options()).send("Triage it.");
    expect(result.failure).toMatchObject({
      kind: "api-key",
      message: expect.stringMatching(/refused/),
    });
  });

  it("does not blame the key for a rate limit the tool got past", async () => {
    let calls = 0;
    api.answer = () =>
      calls++ === 0
        ? apiError(429, "rate_limit_error")
        : apiError(404, "not_found_error", "model: claude-nonexistent-9");
    setScenario({ recording: "unknown-model.jsonl", callApi: 2, exit: 1 });
    const result = await keyed()
      .session(options({ model: "claude-nonexistent-9" }))
      .send("Triage it.");
    expect(api.seen).toHaveLength(2);
    expect(result.failure).toMatchObject({ kind: "unknown-model" });
  });

  it("reads a rate limit that ends the round as a limit that passes, not a bad key", async () => {
    api.answer = () => apiError(429, "rate_limit_error");
    setScenario({ recording: "not-signed-in.jsonl", callApi: true, exit: 1 });
    const result = await keyed().session(options()).send("Triage it.");
    expect(result.failure).toMatchObject({
      kind: "usage-limit",
      message: expect.stringMatching(/rate limit/),
    });
  });

  it("reads an organization out of credit", async () => {
    api.answer = () =>
      apiError(400, "invalid_request_error", "Your credit balance is too low to access the API.");
    setScenario({ recording: "not-signed-in.jsonl", callApi: true, exit: 1 });
    const result = await keyed().session(options()).send("Triage it.");
    expect(result.failure?.message).toMatch(/out of credit/);
  });

  it("checks the key with the API, not with `claude auth status`", async () => {
    setScenario({});
    api.answer = () => ({ status: 200, body: '{"data":[]}' });
    expect(await keyed().check()).toEqual({ ok: true, version: "2.1.332", account: "API key" });
    expect(calls().map((c) => c.args)).toEqual([["--version"]]);
    expect(api.seen.map((r) => r.url)).toEqual(["/v1/models?limit=1"]);

    api.answer = () => apiError(401, "authentication_error");
    expect(await keyed().check()).toMatchObject({ ok: false, failure: { kind: "api-key" } });
  });

  it("keeps the person's own key out of a run on their login", async () => {
    setScenario({ recording: "success-round-0.jsonl" });
    await provider().session(options()).send("Triage it.");
    const [call] = calls();
    expect(call?.env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(call?.env.ANTHROPIC_BASE_URL).toBeUndefined();
  });
});
