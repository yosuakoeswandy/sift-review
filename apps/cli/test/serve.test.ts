// `sift serve`: settings from the environment, the address checks, the
// deployment's API key behind the key proxy, and the log. The agent tool is a
// stand-in for `claude` that calls a stand-in for the Anthropic API through
// the proxy, as the real tool would, and writes the sample's triage.

import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeProvider } from "@sift/agent";
import type { SettingsResponse, TriageState } from "@sift/api-types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError, serverSettingsFromEnv } from "../src/config.ts";
import { serve } from "../src/serve.ts";
import type { Running } from "../src/start.ts";
import { FIXTURE, fileRemote, HEAD, MAIN, sampleSource } from "./fake-agent.ts";
import { fakeAccess, snapshot, type FakeSetup } from "./fake-github.ts";

const KEY = "sk-ant-api03-DEPLOYMENT-KEY-0123456789";
const TOKEN = "ghp_DEPLOYMENT_TOKEN_0123456789";

describe("settings from the environment", () => {
  const base = {
    SIFT_DATA_DIR: "/data",
    GITHUB_TOKEN: TOKEN,
    ANTHROPIC_API_KEY: KEY,
  };
  const problems = (env: Record<string, string>): string[] => {
    try {
      serverSettingsFromEnv({ ...base, ...env });
      return [];
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      return error.message.split("\n");
    }
  };

  it("has defaults for everything but the data directory and the two secrets", () => {
    const settings = serverSettingsFromEnv(base);
    expect(settings).toMatchObject({
      dataDir: "/data",
      listenAddress: "127.0.0.1",
      poll: true,
      githubToken: TOKEN,
      apiKey: KEY,
    });
    expect(settings.publicUrl.origin).toBe("http://localhost:7438");
    expect(settings.config).toMatchObject({
      port: 7438,
      openBrowser: false,
      sync: { intervalMinutes: 3 },
      agent: { provider: "claude", model: null },
      triage: { auto: false, timeoutMinutes: 20 },
    });
  });

  it("reads each variable", () => {
    const settings = serverSettingsFromEnv({
      ...base,
      SIFT_PORT: "8080",
      SIFT_LISTEN_ADDRESS: "0.0.0.0",
      SIFT_CONTAINER: "1",
      SIFT_PUBLIC_URL: "http://127.0.0.1:9000",
      SIFT_AGENT_PROVIDER: "claude",
      SIFT_AGENT_MODEL: "claude-opus-5-5",
      SIFT_TRIAGE_AUTO: "true",
      SIFT_TRIAGE_TIMEOUT_MINUTES: "45",
      SIFT_SYNC_INTERVAL_MINUTES: "0",
    });
    expect(settings).toMatchObject({ listenAddress: "0.0.0.0", poll: false });
    expect(settings.publicUrl.host).toBe("127.0.0.1:9000");
    expect(settings.config).toMatchObject({
      port: 8080,
      agent: { model: "claude-opus-5-5" },
      triage: { auto: true, timeoutMinutes: 45 },
    });
  });

  it("names the variable of each wrong or missing setting, in one sentence", () => {
    const cases: [Record<string, string>, string][] = [
      [{ SIFT_DATA_DIR: "" }, "SIFT_DATA_DIR is not set"],
      [{ SIFT_PORT: "seventy" }, "SIFT_PORT must be a whole number"],
      [{ SIFT_PORT: "70000" }, "SIFT_PORT must be a whole number"],
      [{ SIFT_LISTEN_ADDRESS: "everywhere" }, "SIFT_LISTEN_ADDRESS must be an IP address"],
      [{ SIFT_PUBLIC_URL: "ftp://localhost" }, "SIFT_PUBLIC_URL must start with http"],
      [{ SIFT_PUBLIC_URL: "not a url" }, "SIFT_PUBLIC_URL is not an address"],
      [
        { SIFT_PUBLIC_URL: "http://localhost:7438/sift" },
        "SIFT_PUBLIC_URL must be an address without a path",
      ],
      [{ SIFT_AGENT_PROVIDER: "copilot" }, "SIFT_AGENT_PROVIDER cannot be copilot in server mode"],
      [{ SIFT_AGENT_PROVIDER: "gpt" }, "SIFT_AGENT_PROVIDER must be claude"],
      [{ SIFT_AGENT_MODEL: "two words" }, "SIFT_AGENT_MODEL must be a model name"],
      [{ SIFT_TRIAGE_AUTO: "maybe" }, "SIFT_TRIAGE_AUTO must be true or false"],
      [{ SIFT_TRIAGE_TIMEOUT_MINUTES: "0" }, "SIFT_TRIAGE_TIMEOUT_MINUTES must be a number"],
      [{ SIFT_SYNC_INTERVAL_MINUTES: "often" }, "SIFT_SYNC_INTERVAL_MINUTES must be a number"],
      [{ SIFT_SYNC_INTERVAL_MINUTES: "0.5" }, "SIFT_SYNC_INTERVAL_MINUTES must be 0"],
      [{ GITHUB_TOKEN: " " }, "GITHUB_TOKEN is not set"],
      [{ ANTHROPIC_API_KEY: "" }, "ANTHROPIC_API_KEY is not set"],
    ];
    for (const [env, sentence] of cases) {
      const found = problems(env);
      expect(found, JSON.stringify(env)).toHaveLength(1);
      expect(found[0]).toContain(sentence);
      // Never the value of a secret.
      expect(found[0]).not.toContain(KEY);
      expect(found[0]).not.toContain(TOKEN);
    }
  });

  it("refuses a public address that other machines could reach", () => {
    for (const url of [
      "https://sift.example.com",
      "http://10.0.0.5:7438",
      "http://192.168.1.20",
      "http://0.0.0.0:7438",
      "http://[::]:7438",
      "http://localhost.example.com",
    ]) {
      expect(problems({ SIFT_PUBLIC_URL: url })[0], url).toMatch(
        /^SIFT_PUBLIC_URL must be a loopback address/,
      );
    }
    for (const url of [
      "http://localhost:8080",
      "http://127.0.0.1",
      "http://127.1.2.3:1",
      "http://[::1]:7438",
    ]) {
      expect(problems({ SIFT_PUBLIC_URL: url }), url).toEqual([]);
    }
  });

  it("listens on a loopback address, and on every address only inside the image", () => {
    for (const address of ["127.0.0.1", "127.0.0.2", "::1"]) {
      expect(problems({ SIFT_LISTEN_ADDRESS: address }), address).toEqual([]);
    }
    for (const address of ["0.0.0.0", "::"]) {
      expect(problems({ SIFT_LISTEN_ADDRESS: address })[0], address).toMatch(
        /^SIFT_LISTEN_ADDRESS can be .* only inside Sift's container image/,
      );
      expect(problems({ SIFT_LISTEN_ADDRESS: address, SIFT_CONTAINER: "1" }), address).toEqual([]);
      expect(problems({ SIFT_LISTEN_ADDRESS: address, SIFT_CONTAINER: "true" })).toHaveLength(1);
    }
    // A machine's own network address is never allowed, not even in the image.
    for (const address of ["192.168.1.20", "10.0.0.5", "fe80::1"]) {
      for (const container of ["", "1"]) {
        expect(
          problems({ SIFT_LISTEN_ADDRESS: address, SIFT_CONTAINER: container })[0],
          address,
        ).toMatch(/^SIFT_LISTEN_ADDRESS must be a loopback address/);
      }
    }
  });

  it("needs neither secret nor a data directory for the sample", () => {
    expect(() => serverSettingsFromEnv({}, { sample: true })).not.toThrow();
  });
});

// ---------------------------------------------------------------------------

/** A stand-in for the Anthropic API that answers as the test says. */
interface FakeApi {
  url: string;
  seen: { url: string; headers: IncomingHttpHeaders }[];
  status: number;
  errorType: string;
  close(): Promise<void>;
}

async function startFakeApi(): Promise<FakeApi> {
  const api: FakeApi = {
    url: "",
    seen: [],
    status: 200,
    errorType: "",
    close: () => Promise.resolve(),
  };
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      api.seen.push({ url: req.url ?? "", headers: req.headers });
      if (api.status !== 200) {
        res.writeHead(api.status, { "content-type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: api.errorType, message: "no" } }));
        return;
      }
      if (req.url?.startsWith("/v1/models")) {
        res.writeHead(200, { "content-type": "application/json" }).end('{"data":[]}');
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: "claude-haiku-5-5",
          usage: {
            input_tokens: 9,
            output_tokens: 70,
            cache_read_input_tokens: 5000,
            cache_creation_input_tokens: 800,
          },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  api.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  api.close = () =>
    new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  return api;
}

/**
 * The stand-in for `claude`: prints its version, and for a round asks the API
 * through the address and key it was given, records its environment, writes
 * the sample's triage for the pull request in pr.json, and reports a result.
 */
function standIn(dir: string): string {
  const script = `#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
const dir = ${JSON.stringify(dir)};
const args = process.argv.slice(2);
if (args[0] === "--version") { console.log("2.1.332 (Claude Code)"); process.exit(0); }
fs.readFileSync(0, "utf8");
fs.appendFileSync(path.join(dir, "envs.jsonl"), JSON.stringify(process.env) + "\\n");
const answer = await fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", {
  method: "POST",
  headers: { "x-api-key": process.env.ANTHROPIC_API_KEY, "content-type": "application/json" },
  body: "{}",
});
const said = await answer.text();
const init = { type: "system", subtype: "init", model: "claude-haiku-5-5", session_id: "s" };
console.log(JSON.stringify(init));
if (!answer.ok) {
  console.log(JSON.stringify({ type: "assistant", error: "authentication_failed", message: { content: [] } }));
  console.log(JSON.stringify({ type: "result", is_error: true, result: "Invalid API key · Fix external API key", session_id: "s" }));
  process.exit(1);
}
const rule = args[args.indexOf("--allowedTools") + 1];
const out = rule.slice("Edit(/".length, -1);
const input = args[args.indexOf("--add-dir") + 1];
const pr = JSON.parse(fs.readFileSync(path.join(input, "pr.json"), "utf8"));
const triage = JSON.parse(fs.readFileSync(${JSON.stringify(join(FIXTURE, "sift-triage.json"))}, "utf8"));
triage.pr = { ...triage.pr, number: pr.number, headSha: pr.headRefOid };
fs.writeFileSync(out, JSON.stringify(triage));
console.log(JSON.stringify({
  type: "result", is_error: false, result: "Done.", session_id: "s", num_turns: 3,
  total_cost_usd: 0.0123,
  usage: { input_tokens: 9, output_tokens: 70, cache_read_input_tokens: 5000, cache_creation_input_tokens: 800 },
}));
`;
  const bin = join(dir, "claude");
  writeFileSync(bin, script);
  chmodSync(bin, 0o755);
  return bin;
}

describe("sift serve", () => {
  let dir: string;
  let api: FakeApi;
  let fake: FakeSetup;
  let lines: string[];
  let running: Running | null;

  beforeEach(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "sift-serve-")));
    sampleSource(dir, [88]);
    api = await startFakeApi();
    fake = fakeAccess();
    fake.github.pulls = [snapshot(88, { headSha: HEAD, headRef: "feature/88", baseRef: "main" })];
    fake.github.fullOver = { changedFiles: 11 };
    fake.github.baseSha = MAIN;
    lines = [];
    running = null;
  });

  afterEach(async () => {
    await running?.close();
    await api.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const env = (over: Record<string, string> = {}) => ({
    SIFT_DATA_DIR: join(dir, "data"),
    SIFT_PORT: "0",
    SIFT_PUBLIC_URL: "http://127.0.0.1:7999",
    SIFT_SYNC_INTERVAL_MINUTES: "0",
    GITHUB_TOKEN: TOKEN,
    ANTHROPIC_API_KEY: KEY,
    ...over,
  });

  async function startServe(over: Record<string, string> = {}): Promise<Running> {
    const bin = standIn(dir);
    const webDir = join(dir, "web");
    mkdirSync(webDir, { recursive: true });
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>Sift</title>");
    running = await serve(false, {
      env: env(over),
      log: (event, fields) => lines.push(JSON.stringify({ event, ...fields })),
      access: fake.access,
      webDir,
      provider: (settings) =>
        claudeProvider({
          command: bin,
          env: { PATH: process.env.PATH ?? "", HOME: dir },
          credential: { kind: "api-key", key: settings.apiKey ?? "" },
          apiUpstream: api.url,
        }),
      triage: { remote: fileRemote(dir) },
    });
    return running;
  }

  /**
   * Ask the server as a browser at the public address would. Not `fetch`: it
   * does not let a caller choose the Host header.
   */
  const call = (
    path: string,
    init: { method?: string; headers?: Record<string, string> } = {},
    host = "127.0.0.1:7999",
  ) =>
    new Promise<{ status: number; json: () => Promise<unknown> }>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: running?.port,
          path,
          method: init.method ?? "GET",
          headers: { ...init.headers, host },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (body += chunk));
          res.on("end", () =>
            resolve({ status: res.statusCode ?? 0, json: () => Promise.resolve(JSON.parse(body)) }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    });

  async function waitForRun(): Promise<TriageState> {
    const until = Date.now() + 15_000;
    for (;;) {
      const state = (await (
        await call("/api/repos/acme/shop/pulls/88/triage")
      ).json()) as TriageState;
      if (state.lastRun && !["queued", "running"].includes(state.lastRun.status)) return state;
      if (Date.now() > until) throw new Error(`The run did not end: ${JSON.stringify(state)}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  it("starts without config.json, answers at its public address and logs one JSON line per event", async () => {
    const server = await startServe();
    expect(existsSync(join(dir, "data", "config.json"))).toBe(false);
    expect(statSync(join(dir, "data")).mode & 0o777).toBe(0o700);
    expect(server.url).toBe("http://127.0.0.1:7999");

    expect((await call("/api/health")).status).toBe(200);
    expect((await call("/api/health", {}, "localhost:7438")).status).toBe(200);
    const elsewhere = await call("/api/health", {}, "sift.example.com");
    expect(elsewhere.status).toBe(403);
    expect(await elsewhere.json()).toEqual({
      error: "Sift only answers at http://127.0.0.1:7999.",
    });

    // A change sent by a page of another website is refused; one from Sift's own page is not.
    const ask = (headers: Record<string, string>) =>
      call("/api/repos/acme/shop/pulls/88/triage", { method: "POST", headers });
    expect((await ask({ origin: "https://evil.example" })).status).toBe(403);
    expect((await ask({ "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await ask({ origin: "http://127.0.0.1:7999" })).status).toBe(202);
    await waitForRun();

    for (const line of lines) expect(() => JSON.parse(line) as unknown).not.toThrow();
    expect(lines.map((line) => (JSON.parse(line) as { event: string }).event)).toContain(
      "sift.started",
    );
  });

  it("runs the agent on the key without giving it the key, and keeps the key out of every file and log line", async () => {
    await startServe();
    const settings = (await (await call("/api/settings")).json()) as SettingsResponse;
    expect(settings).toMatchObject({
      source: "environment",
      configFile: null,
      credential: "api-key",
      names: { model: "SIFT_AGENT_MODEL", timeoutMinutes: "SIFT_TRIAGE_TIMEOUT_MINUTES" },
      check: { ok: true, account: "API key" },
    });
    expect(JSON.stringify(settings)).not.toContain(KEY);

    const asked = await call("/api/repos/acme/shop/pulls/88/triage", {
      method: "POST",
      headers: { origin: "http://127.0.0.1:7999" },
    });
    expect(asked.status).toBe(202);
    const state = await waitForRun();
    expect(state.lastRun?.status).toBe("succeeded");
    await running?.triage.idle();

    // The agent tool had a run secret and the proxy's address; the API got the key.
    const envs = readFileSync(join(dir, "envs.jsonl"), "utf8");
    expect(envs).not.toContain(KEY);
    expect(envs).not.toContain(TOKEN);
    const agentEnv = JSON.parse(envs.split("\n")[0] ?? "{}") as Record<string, string>;
    expect(agentEnv.ANTHROPIC_API_KEY).toMatch(/^sift-run-/);
    expect(agentEnv.ANTHROPIC_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const messages = api.seen.filter((r) => r.url === "/v1/messages");
    expect(messages).toHaveLength(1);
    expect(messages[0]?.headers["x-api-key"]).toBe(KEY);

    // The token counts the API reported are stored with the run.
    const usage = running?.store.sqlite
      .prepare("select usage from triage_runs order by id desc limit 1")
      .get() as { usage: string };
    expect(JSON.parse(usage.usage).raw.api).toEqual({
      requests: 1,
      inputTokens: 9,
      outputTokens: 70,
      cacheReadTokens: 5000,
      cacheWriteTokens: 800,
    });

    const finished = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(finished.find((l) => l.event === "run.finished")).toMatchObject({
      status: "succeeded",
      costUsd: 0.0123,
    });

    // Neither secret in any line of the log, nor in any file under the data directory.
    await running?.close();
    running = null;
    for (const line of lines) {
      expect(line).not.toContain(KEY);
      expect(line).not.toContain(TOKEN);
    }
    for (const file of filesUnder(join(dir, "data"))) {
      const content = readFileSync(file);
      expect(content.includes(KEY), file).toBe(false);
      expect(content.includes(TOKEN), file).toBe(false);
    }
  });

  it("reads a wrong key as the key's fault, on the settings page and for a run", async () => {
    api.status = 401;
    api.errorType = "authentication_error";
    await startServe();
    const settings = (await (await call("/api/settings?fresh=1")).json()) as SettingsResponse;
    expect(settings.check).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^The Anthropic API key was refused/),
    });

    // Asked for anyway: the round fails on the key, not on a sign-in.
    await call("/api/repos/acme/shop/pulls/88/triage", {
      method: "POST",
      headers: { origin: "http://127.0.0.1:7999" },
    });
    const state = await waitForRun();
    expect(state.lastRun).toMatchObject({ status: "failed", failureKind: "api-key" });
    expect(state.lastRun?.error).toMatch(/^The Anthropic API key was refused/);
    expect(lines.join("\n")).not.toContain(KEY);
  });

  it("serves the sample without secrets", async () => {
    running = await serve(true, {
      env: { SIFT_PORT: "0", SIFT_SYNC_INTERVAL_MINUTES: "0" },
      log: (event) => lines.push(event),
    });
    const health = await fetch(`http://127.0.0.1:${running.port}/api/health`);
    expect(health.status).toBe(200);
    expect(lines).toContain("sift.started");
    expect(lines).not.toContain("sift.warning");
  });

  it("warns in its log when it listens on every address of the container", async () => {
    running = await serve(true, {
      env: {
        SIFT_PORT: "0",
        SIFT_SYNC_INTERVAL_MINUTES: "0",
        SIFT_LISTEN_ADDRESS: "0.0.0.0",
        SIFT_CONTAINER: "1",
      },
      log: (event, fields) => lines.push(JSON.stringify({ event, ...fields })),
    });
    const warning = lines
      .map((l) => JSON.parse(l) as Record<string, string>)
      .find((l) => l.event === "sift.warning");
    expect(warning?.message).toMatch(/-p 127\.0\.0\.1:/);
  });
});

function filesUnder(root: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}
