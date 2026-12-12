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
import {
  claudeApiProvider,
  claudeProvider,
  fakeAnthropic,
  type Boundary,
  type BoundaryGrants,
} from "@sift/agent";
import type { SettingsResponse, TriageState } from "@sift/api-types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError, serverSettingsFromEnv } from "../src/config.ts";
import { serve, type ServeOptions } from "../src/serve.ts";
import { StartError, type Running } from "../src/start.ts";
import { FIXTURE, fileRemote, HEAD, MAIN, sampleSource, sampleTriage } from "./fake-agent.ts";
import { FakeApp, privateKey } from "./fake-app.ts";
import { snapshot, type FakeGitHub } from "./fake-github.ts";

const KEY = "sk-ant-api03-DEPLOYMENT-KEY-0123456789";
const CLIENT_SECRET = "client-secret";
const ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

/** The variables of the GitHub App and the sign-in. */
const signInEnv = () => ({
  SIFT_GITHUB_APP_ID: "1",
  SIFT_GITHUB_APP_CLIENT_ID: "Iv1.test",
  SIFT_GITHUB_APP_CLIENT_SECRET: CLIENT_SECRET,
  SIFT_GITHUB_APP_PRIVATE_KEY: privateKey(),
  SIFT_ENCRYPTION_KEY: ENCRYPTION_KEY,
  SIFT_ALLOWED_ORGS: "acme",
});

describe("settings from the environment", () => {
  const base = () => ({
    SIFT_DATA_DIR: "/data",
    ANTHROPIC_API_KEY: KEY,
    ...signInEnv(),
  });
  const problems = (env: Record<string, string>): string[] => {
    try {
      serverSettingsFromEnv({ ...base(), ...env });
      return [];
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error;
      return error.message.split("\n");
    }
  };

  it("has defaults for everything but the data directory, the App and the key", () => {
    const settings = serverSettingsFromEnv(base());
    expect(settings).toMatchObject({
      dataDir: "/data",
      listenAddress: "127.0.0.1",
      poll: true,
      apiKey: KEY,
    });
    expect(settings.signIn).toMatchObject({
      app: { appId: "1", clientId: "Iv1.test", clientSecret: CLIENT_SECRET },
      allowedUsers: [],
      allowedOrgs: ["acme"],
    });
    expect(settings.signIn?.encryptionKey).toHaveLength(32);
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
    const dir = mkdtempSync(join(tmpdir(), "sift-key-"));
    const keyFile = join(dir, "app.pem");
    writeFileSync(keyFile, privateKey());
    const settings = serverSettingsFromEnv({
      ...base(),
      SIFT_GITHUB_APP_PRIVATE_KEY: "",
      SIFT_GITHUB_APP_PRIVATE_KEY_FILE: keyFile,
      SIFT_ALLOWED_USERS: "Alice, bob",
      SIFT_ALLOWED_ORGS: "",
      SIFT_ENCRYPTION_KEY: "ab".repeat(32),
      SIFT_PORT: "8080",
      SIFT_LISTEN_ADDRESS: "0.0.0.0",
      SIFT_PUBLIC_URL: "https://sift.example.com",
      SIFT_AGENT_PROVIDER: "claude",
      SIFT_AGENT_MODEL: "claude-opus-5-5",
      SIFT_TRIAGE_AUTO: "true",
      SIFT_TRIAGE_TIMEOUT_MINUTES: "45",
      SIFT_SYNC_INTERVAL_MINUTES: "0",
    });
    rmSync(dir, { recursive: true, force: true });
    expect(settings).toMatchObject({ listenAddress: "0.0.0.0", poll: false });
    expect(settings.signIn).toMatchObject({ allowedUsers: ["alice", "bob"], allowedOrgs: [] });
    expect(settings.signIn?.app.privateKey).toBe(privateKey());
    expect(settings.signIn?.encryptionKey).toEqual(Buffer.alloc(32, 0xab));
    expect(settings.publicUrl.origin).toBe("https://sift.example.com");
    expect(settings.config).toMatchObject({
      port: 8080,
      agent: { model: "claude-opus-5-5" },
      triage: { auto: true, timeoutMinutes: 45 },
    });
    // A key pasted with its line breaks written as \n.
    const escaped = serverSettingsFromEnv({
      ...base(),
      SIFT_GITHUB_APP_PRIVATE_KEY: privateKey().replaceAll("\n", "\\n"),
    });
    expect(escaped.signIn?.app.privateKey).toBe(privateKey());
  });

  it("reads the limits of a day, with defaults, and 0 as none", () => {
    expect(serverSettingsFromEnv(base()).limits).toEqual({
      runsPerDay: 200,
      runsPerPersonPerDay: 50,
      usdPerDay: 20,
    });
    const set = serverSettingsFromEnv({
      ...base(),
      SIFT_LIMIT_RUNS_PER_DAY: "30",
      SIFT_LIMIT_RUNS_PER_PERSON_PER_DAY: "0",
      SIFT_LIMIT_USD_PER_DAY: "2.5",
    });
    expect(set.limits).toEqual({ runsPerDay: 30, runsPerPersonPerDay: null, usdPerDay: 2.5 });
    expect(problems({ SIFT_LIMIT_RUNS_PER_DAY: "many" })[0]).toMatch(
      /^SIFT_LIMIT_RUNS_PER_DAY must be a whole number/,
    );
    expect(problems({ SIFT_LIMIT_USD_PER_DAY: "-1" })[0]).toMatch(
      /^SIFT_LIMIT_USD_PER_DAY must be a number/,
    );
  });

  it("keeps runs inside the boundary unless the address is this machine's", () => {
    expect(serverSettingsFromEnv(base()).boundary).toBe("landlock");
    expect(serverSettingsFromEnv({ ...base(), SIFT_RUN_BOUNDARY: "none" }).boundary).toBe("none");
    expect(
      problems({ SIFT_RUN_BOUNDARY: "none", SIFT_PUBLIC_URL: "https://sift.example.com" })[0],
    ).toMatch(/^SIFT_RUN_BOUNDARY can be none only when SIFT_PUBLIC_URL is a loopback address/);
    // Nor when it listens where other machines reach it, outside the container image.
    for (const address of ["0.0.0.0", "192.168.1.20"]) {
      expect(problems({ SIFT_RUN_BOUNDARY: "none", SIFT_LISTEN_ADDRESS: address })[0]).toMatch(
        /^SIFT_RUN_BOUNDARY can be none only when SIFT_LISTEN_ADDRESS is a loopback address/,
      );
    }
    expect(
      serverSettingsFromEnv({
        ...base(),
        SIFT_RUN_BOUNDARY: "none",
        SIFT_LISTEN_ADDRESS: "0.0.0.0",
        SIFT_CONTAINER: "1",
      }).boundary,
    ).toBe("none");
    expect(problems({ SIFT_RUN_BOUNDARY: "docker" })[0]).toMatch(
      /^SIFT_RUN_BOUNDARY must be landlock or none/,
    );
  });

  it("takes the Anthropic API called by Sift itself: with the key, and with no boundary to set", () => {
    const env = { ...base(), SIFT_AGENT_PROVIDER: "claude-api" };
    const settings = serverSettingsFromEnv(env);
    expect(settings.config.agent.provider).toBe("claude-api");
    expect(settings.apiKey).toBe(KEY);
    expect(problems({ SIFT_AGENT_PROVIDER: "claude-api", ANTHROPIC_API_KEY: "" })[0]).toMatch(
      /^ANTHROPIC_API_KEY is not set/,
    );
    // No agent tool is started, so where Sift listens says nothing about a boundary.
    expect(
      serverSettingsFromEnv({
        ...env,
        SIFT_RUN_BOUNDARY: "none",
        SIFT_PUBLIC_URL: "https://sift.example.com",
        SIFT_LISTEN_ADDRESS: "0.0.0.0",
      }).config.agent.provider,
    ).toBe("claude-api");
    expect(problems({ SIFT_AGENT_PROVIDER: "claude-api", SIFT_RUN_BOUNDARY: "docker" })[0]).toMatch(
      /^SIFT_RUN_BOUNDARY must be landlock or none/,
    );
  });

  it("takes Copilot without an API key", () => {
    const settings = serverSettingsFromEnv({
      ...base(),
      ANTHROPIC_API_KEY: "",
      SIFT_AGENT_PROVIDER: "copilot",
    });
    expect(settings.config.agent.provider).toBe("copilot");
    expect(settings.apiKey).toBeNull();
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
      [{ SIFT_AGENT_PROVIDER: "gpt" }, "SIFT_AGENT_PROVIDER must be claude, claude-api or copilot"],
      [{ SIFT_AGENT_MODEL: "two words" }, "SIFT_AGENT_MODEL must be a model name"],
      [{ SIFT_TRIAGE_AUTO: "maybe" }, "SIFT_TRIAGE_AUTO must be true or false"],
      [{ SIFT_TRIAGE_TIMEOUT_MINUTES: "0" }, "SIFT_TRIAGE_TIMEOUT_MINUTES must be a number"],
      [{ SIFT_SYNC_INTERVAL_MINUTES: "often" }, "SIFT_SYNC_INTERVAL_MINUTES must be a number"],
      [{ SIFT_SYNC_INTERVAL_MINUTES: "0.5" }, "SIFT_SYNC_INTERVAL_MINUTES must be 0"],
      [{ ANTHROPIC_API_KEY: "" }, "ANTHROPIC_API_KEY is not set"],
      [{ SIFT_GITHUB_APP_ID: "" }, "SIFT_GITHUB_APP_ID is not set"],
      [{ SIFT_GITHUB_APP_ID: "sift" }, "SIFT_GITHUB_APP_ID must be the App's number"],
      [{ SIFT_GITHUB_APP_CLIENT_ID: "" }, "SIFT_GITHUB_APP_CLIENT_ID is not set"],
      [{ SIFT_GITHUB_APP_CLIENT_SECRET: "" }, "SIFT_GITHUB_APP_CLIENT_SECRET is not set"],
      [{ SIFT_GITHUB_APP_PRIVATE_KEY: "" }, "SIFT_GITHUB_APP_PRIVATE_KEY is not set"],
      [
        { SIFT_GITHUB_APP_PRIVATE_KEY: "not a key" },
        "SIFT_GITHUB_APP_PRIVATE_KEY is not a private key",
      ],
      [
        { SIFT_GITHUB_APP_PRIVATE_KEY: "", SIFT_GITHUB_APP_PRIVATE_KEY_FILE: "/nope/app.pem" },
        "SIFT_GITHUB_APP_PRIVATE_KEY_FILE names a file Sift cannot read",
      ],
      [{ SIFT_ENCRYPTION_KEY: "" }, "SIFT_ENCRYPTION_KEY is not set"],
      [{ SIFT_ENCRYPTION_KEY: "short" }, "SIFT_ENCRYPTION_KEY must be 32 bytes"],
      [{ SIFT_ALLOWED_ORGS: "" }, "SIFT_ALLOWED_USERS and SIFT_ALLOWED_ORGS are both empty"],
      [{ SIFT_ALLOWED_ORGS: "acme, not/a/name" }, "SIFT_ALLOWED_ORGS must hold GitHub names"],
      [
        { SIFT_PUBLIC_URL: "http://sift.example.com" },
        "SIFT_PUBLIC_URL must start with https:// unless it is a loopback address",
      ],
    ];
    for (const [env, sentence] of cases) {
      const found = problems(env);
      expect(found, JSON.stringify(env)).toHaveLength(1);
      expect(found[0]).toContain(sentence);
      // Never the value of a secret.
      for (const secret of [KEY, CLIENT_SECRET, ENCRYPTION_KEY, "PRIVATE KEY-----\nMII"]) {
        expect(found[0]).not.toContain(secret);
      }
    }
  });

  it("takes a public address and any listen address, now that people sign in", () => {
    for (const url of [
      "https://sift.example.com",
      "https://10.0.0.5:7438",
      "http://localhost:8080",
      "http://127.0.0.1",
      "http://[::1]:7438",
    ]) {
      expect(problems({ SIFT_PUBLIC_URL: url }), url).toEqual([]);
    }
    for (const address of ["127.0.0.1", "::1", "0.0.0.0", "::", "10.0.0.5"]) {
      expect(problems({ SIFT_LISTEN_ADDRESS: address }), address).toEqual([]);
    }
  });

  it("keeps the sample, which has no sign-in, on this machine", () => {
    const sample = (env: Record<string, string>): string[] => {
      try {
        serverSettingsFromEnv(env, { sample: true });
        return [];
      } catch (error) {
        if (!(error instanceof ConfigError)) throw error;
        return error.message.split("\n");
      }
    };
    expect(sample({})).toEqual([]);
    expect(sample({ SIFT_PUBLIC_URL: "https://sift.example.com" })[0]).toMatch(
      /^SIFT_PUBLIC_URL must be a loopback address/,
    );
    expect(sample({ SIFT_LISTEN_ADDRESS: "0.0.0.0" })[0]).toMatch(
      /only inside Sift's container image/,
    );
    expect(sample({ SIFT_LISTEN_ADDRESS: "0.0.0.0", SIFT_CONTAINER: "1" })).toEqual([]);
    expect(sample({ SIFT_LISTEN_ADDRESS: "192.168.1.20", SIFT_CONTAINER: "1" })[0]).toMatch(
      /must be a loopback address/,
    );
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
// As the real tool does: a transcript of the session, with the code it read, in its own folder.
const own = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(dir, "no-config"), "projects");
fs.mkdirSync(own, { recursive: true });
fs.writeFileSync(path.join(own, "session.jsonl"), "THE-CODE-IT-READ\\n");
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
  let fake: FakeApp;
  let github: FakeGitHub;
  let lines: string[];
  let running: Running | null;
  /** The session cookie of the person signed in, "name=value". */
  let cookie: string;
  /** What each round was granted inside the boundary. */
  let granted: BoundaryGrants[];
  /** A boundary that surrounds nothing and records what it was asked for. */
  const recording: Boundary = {
    name: "landlock",
    check: () => Promise.resolve({ ok: true, detail: "a stand-in" }),
    wrap: (command, args, grants) => {
      granted.push(grants);
      return { command, args };
    },
  };

  beforeEach(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "sift-serve-")));
    sampleSource(dir, [88]);
    api = await startFakeApi();
    fake = new FakeApp();
    github = fake.person("alice", [{ id: 99, account: "acme", type: "Organization" }]);
    github.pulls = [snapshot(88, { headSha: HEAD, headRef: "feature/88", baseRef: "main" })];
    github.fullOver = { changedFiles: 11 };
    github.baseSha = MAIN;
    lines = [];
    running = null;
    cookie = "";
    granted = [];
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
    ANTHROPIC_API_KEY: KEY,
    ...signInEnv(),
    ...over,
  });

  async function startServe(
    over: Record<string, string> = {},
    options: Partial<ServeOptions> = {},
  ): Promise<Running> {
    const bin = standIn(dir);
    const webDir = join(dir, "web");
    mkdirSync(webDir, { recursive: true });
    writeFileSync(join(webDir, "index.html"), "<!doctype html><title>Sift</title>");
    const settings = env(over);
    running = await serve(false, {
      env: settings,
      log: (event, fields) => lines.push(JSON.stringify({ event, ...fields })),
      app: fake.app(serverSettingsFromEnv(settings).signIn ?? undefined),
      createClient: fake.createClient,
      webDir,
      boundary: recording,
      provider: (settings) =>
        claudeProvider({
          command: bin,
          env: { PATH: process.env.PATH ?? "", HOME: dir },
          credential: { kind: "api-key", key: settings.apiKey ?? "" },
          apiUpstream: api.url,
          boundary: recording,
        }),
      triage: { remote: fileRemote(dir) },
      ...options,
    });
    // Sign in as alice, as the browser would.
    const begin = await call("/auth/sign-in");
    const state = (begin.headers["set-cookie"] ?? [])[0]?.split(";")[0] ?? "";
    const back = new URL(fake.agree(String(begin.headers.location), "alice"));
    const done = await call(`${back.pathname}${back.search}`, { headers: { cookie: state } });
    expect(done.status).toBe(302);
    cookie =
      (done.headers["set-cookie"] ?? [])
        .find((line) => line.startsWith("__Host-sift-session="))
        ?.split(";")[0] ?? "";
    expect(cookie).not.toBe("");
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
    new Promise<{
      status: number;
      headers: IncomingHttpHeaders;
      json: () => Promise<unknown>;
    }>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: running?.port,
          path,
          method: init.method ?? "GET",
          headers: { ...(cookie ? { cookie } : {}), ...init.headers, host },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk: string) => (body += chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              json: () => Promise.resolve(JSON.parse(body)),
            }),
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
    // Health probes from a load balancer use any name; nothing else does.
    expect((await call("/api/health", {}, "10.0.0.4:7438")).status).toBe(200);
    const elsewhere = await call("/api/session", {}, "sift.example.com");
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
    const events = lines.map((line) => (JSON.parse(line) as { event: string }).event);
    expect(events).toContain("sift.started");
    expect(events).toContain("sign-in");
    expect(events).toContain("github.checked");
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
    const secrets = [
      KEY,
      CLIENT_SECRET,
      ENCRYPTION_KEY,
      ...fake.tokens.keys(),
      ...fake.refreshTokens.keys(),
    ];
    for (const secret of secrets) expect(envs).not.toContain(secret);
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

    // No secret in any line of the log, nor in any file under the data directory:
    // not the key, not the App's, not alice's tokens.
    await running?.close();
    running = null;
    for (const line of lines) {
      for (const secret of secrets) expect(line).not.toContain(secret);
    }
    for (const file of filesUnder(join(dir, "data"))) {
      const content = readFileSync(file);
      for (const secret of secrets) expect(content.includes(secret), file).toBe(false);
    }
  });

  it("puts each round inside the boundary with the run's folders and Sift's two ports, and deletes the tool's own files after the run", async () => {
    await startServe();
    const settings = (await (await call("/api/settings")).json()) as SettingsResponse;
    expect(settings.boundary).toEqual({ name: "landlock", ok: true, detail: "a stand-in" });
    await call("/api/repos/acme/shop/pulls/88/triage", {
      method: "POST",
      headers: { origin: "http://127.0.0.1:7999" },
    });
    expect((await waitForRun()).lastRun?.status).toBe("succeeded");
    await running?.triage.idle();

    const run = join(realpathSync(join(dir, "data")), "runs", "1");
    expect(granted).toHaveLength(1);
    expect(granted[0]?.read).toEqual([
      join(run, "checkout"),
      join(run, "input"),
      join(run, "out"),
      join(run, "skill"),
    ]);
    expect(granted[0]?.write).toEqual([join(run, "out"), join(run, "home"), join(run, "tmp")]);
    // Sift's tool server and the key proxy, and nothing else on the network.
    const agentEnv = JSON.parse(
      readFileSync(join(dir, "envs.jsonl"), "utf8").split("\n")[0] ?? "{}",
    ) as Record<string, string>;
    const proxyPort = Number(new URL(agentEnv.ANTHROPIC_BASE_URL ?? "").port);
    expect(new Set(granted[0]?.connect).size).toBe(2);
    expect(granted[0]?.connect).toContain(proxyPort);
    expect(granted[0]?.openNetwork).toBeUndefined();

    // The tool's home was the run's, and went with the checkout.
    expect(agentEnv.HOME).toBe(join(run, "home"));
    expect(agentEnv.TMPDIR).toBe(join(run, "tmp"));
    expect(agentEnv.CLAUDE_CONFIG_DIR).toBe(join(run, "home", ".claude"));
    expect(readdirSync(run).sort()).toEqual(["input", "log", "out", "skill"]);
    for (const file of filesUnder(join(dir, "data"))) {
      expect(readFileSync(file).includes("THE-CODE-IT-READ"), file).toBe(false);
    }
  });

  it("runs triage through the Anthropic API with no agent tool, on a host that could set no boundary up", async () => {
    const anthropic = fakeAnthropic({
      steps: [
        { calls: [{ name: "submit", input: { triage: sampleTriage } }] },
        { text: "Triaged." },
      ],
    });
    const lacking: Boundary = {
      ...recording,
      check: () => Promise.resolve({ ok: false, message: "No Landlock on this host." }),
    };
    await startServe(
      { SIFT_AGENT_PROVIDER: "claude-api" },
      {
        boundary: lacking,
        provider: (settings) =>
          claudeApiProvider({
            credential: { kind: "api-key", key: settings.apiKey ?? "" },
            fetch: anthropic.fetch,
            maxRetries: 0,
          }),
      },
    );
    const settings = (await (await call("/api/settings")).json()) as SettingsResponse;
    expect(settings).toMatchObject({
      provider: "claude-api",
      providerLabel: "Claude API",
      providerTested: true,
      credential: "api-key",
      model: "claude-haiku-5-5",
      check: { ok: true, account: "API key" },
      boundary: { name: "no-tool", ok: true, detail: null },
    });

    const asked = await call("/api/repos/acme/shop/pulls/88/triage", {
      method: "POST",
      headers: { origin: "http://127.0.0.1:7999" },
    });
    expect(asked.status).toBe(202);
    expect((await waitForRun()).lastRun?.status).toBe("succeeded");
    await running?.triage.idle();

    // Nothing was started, so nothing was put inside a boundary, and the run
    // has no folder for a tool's own files.
    expect(granted).toEqual([]);
    expect(existsSync(join(dir, "envs.jsonl"))).toBe(false);
    const run = join(realpathSync(join(dir, "data")), "runs", "1");
    expect(readdirSync(run).sort()).toEqual(["input", "log", "out", "skill"]);
    // The key went to the API from Sift's own process, and nowhere else.
    expect(anthropic.messages()).toHaveLength(2);
    expect(JSON.stringify(anthropic.messages()[0]?.headers)).toContain(KEY);

    // The cost Sift computed is what the day's limit counts and the page shows.
    const cost = (2 * (10 * 0.1 + 20 * 0.5)) / 1e6;
    const after = (await (await call("/api/settings")).json()) as SettingsResponse;
    expect(after.spending?.today.runs).toBe(1);
    expect(after.spending?.today.costUsd).toBeCloseTo(cost, 12);
    expect(after.spending?.today.runsWithoutCost).toBe(0);

    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.find((line) => line.event === "sift.started")).toMatchObject({
      provider: "claude-api",
      model: "claude-haiku-5-5",
      credential: "api-key",
      boundary: "no-tool",
    });
    expect(events.filter((line) => line.event === "sift.warning")).toEqual([]);
    expect(events.find((line) => line.event === "run.finished")).toMatchObject({
      status: "succeeded",
    });

    await running?.close();
    running = null;
    for (const line of lines) expect(line).not.toContain(KEY);
    for (const file of filesUnder(join(dir, "data"))) {
      expect(readFileSync(file).includes(KEY), file).toBe(false);
    }
  });

  it("stops asking for runs through the API once the day's money is spent", async () => {
    // One request of a million output tokens on Haiku is $0.50.
    const anthropic = fakeAnthropic({
      steps: [
        {
          calls: [{ name: "submit", input: { triage: sampleTriage } }],
          usage: { output: 1_000_000 },
        },
        { text: "Triaged." },
      ],
    });
    await startServe(
      { SIFT_AGENT_PROVIDER: "claude-api", SIFT_LIMIT_USD_PER_DAY: "0.25" },
      {
        provider: (settings) =>
          claudeApiProvider({
            credential: { kind: "api-key", key: settings.apiKey ?? "" },
            fetch: anthropic.fetch,
            maxRetries: 0,
          }),
      },
    );
    const ask = () =>
      call("/api/repos/acme/shop/pulls/88/triage", {
        method: "POST",
        headers: { origin: "http://127.0.0.1:7999" },
      });
    expect((await ask()).status).toBe(202);
    expect((await waitForRun()).lastRun?.status).toBe("succeeded");
    await running?.triage.idle();
    const refused = await ask();
    expect(refused.status).toBe(429);
    // The sentence of the money limit, with the cost Sift computed for the one run.
    expect(await refused.json()).toMatchObject({
      code: "limit-reached",
      error: expect.stringMatching(
        /^This Sift has spent \$0\.50 on runs today, and its limit is \$0\.25 a day/,
      ),
    });
  });

  it("refuses to start on a host that cannot set the boundary up, and says what the host lacks", async () => {
    const lacking: Boundary = {
      ...recording,
      check: () =>
        Promise.resolve({
          ok: false,
          message: "This host cannot set up the boundary: no Landlock.",
        }),
    };
    const settings = env();
    const refused = serve(false, {
      env: settings,
      log: () => undefined,
      app: fake.app(serverSettingsFromEnv(settings).signIn ?? undefined),
      createClient: fake.createClient,
      boundary: lacking,
    });
    await expect(refused).rejects.toThrow(StartError);
    await expect(refused).rejects.toThrow(/no Landlock\.\nTo try Sift on this machine/);
    // Nothing was opened or created.
    expect(existsSync(join(dir, "data"))).toBe(false);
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

  it("answers nothing but the sign-in page without a session", async () => {
    await startServe();
    cookie = "";
    expect((await call("/api/inbox")).status).toBe(401);
    expect((await call("/api/repos/acme/shop/pulls/88/triage")).status).toBe(401);
    expect((await call("/")).status).toBe(401);
    expect((await call("/api/health")).status).toBe(200);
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
