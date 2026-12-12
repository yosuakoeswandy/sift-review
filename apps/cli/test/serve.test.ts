// `sift serve`: settings from the environment, the address checks, the
// deployment's API key, and the log. Runs go through the `claude-api`
// provider against a stand-in for the Anthropic API, whose model submits the
// sample's triage.

import {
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
import { request, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claudeApiProvider,
  copilotSdkProvider,
  fakeAnthropic,
  fakeCopilot,
  type FakeAnthropic,
} from "@sift/agent";
import type { SettingsResponse, TriageState } from "@sift/api-types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError, SERVER_VARIABLES, serverSettingsFromEnv } from "../src/config.ts";
import { serve, type ServeOptions } from "../src/serve.ts";
import type { Running } from "../src/start.ts";
import { fileRemote, HEAD, MAIN, sampleSource, sampleTriage } from "./fake-agent.ts";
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
      agent: { provider: "claude-api", model: null, effort: "medium" },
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
      SIFT_AGENT_PROVIDER: "claude-api",
      SIFT_AGENT_MODEL: "claude-opus-5-5",
      SIFT_AGENT_EFFORT: "high",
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
      agent: { model: "claude-opus-5-5", effort: "high" },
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

  it("offers only providers whose model has nothing but Sift's functions, and says what to set in place of an agent tool", () => {
    expect(serverSettingsFromEnv(base()).config.agent.provider).toBe("claude-api");
    for (const [tool, instead] of [
      ["claude", "set it to claude-api"],
      ["copilot", "set SIFT_AGENT_PROVIDER=copilot-sdk"],
    ] as const) {
      const found = problems({ SIFT_AGENT_PROVIDER: tool });
      expect(found).toHaveLength(1);
      expect(found[0]).toMatch(
        new RegExp(
          `^SIFT_AGENT_PROVIDER=${tool} is not offered by sift serve: .* runs only in the local sift`,
        ),
      );
      expect(found[0]).toContain(instead);
    }
  });

  it("takes Copilot through its SDK without an Anthropic API key", () => {
    const settings = serverSettingsFromEnv({
      ...base(),
      ANTHROPIC_API_KEY: "",
      SIFT_AGENT_PROVIDER: "copilot-sdk",
    });
    expect(settings.config.agent.provider).toBe("copilot-sdk");
    expect(settings.apiKey).toBeNull();
  });

  it("keeps a run of copilot-sdk within the hour its installation token lasts", () => {
    const copilot = { ANTHROPIC_API_KEY: "", SIFT_AGENT_PROVIDER: "copilot-sdk" };
    expect(
      serverSettingsFromEnv({ ...base(), ...copilot, SIFT_TRIAGE_TIMEOUT_MINUTES: "60" }).config
        .triage.timeoutMinutes,
    ).toBe(60);
    const found = problems({ ...copilot, SIFT_TRIAGE_TIMEOUT_MINUTES: "90" });
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("SIFT_TRIAGE_TIMEOUT_MINUTES must be at most 60 with copilot-sdk");
    expect(problems({ SIFT_TRIAGE_TIMEOUT_MINUTES: "90" })).toEqual([]);
  });

  it("ignores SIFT_RUN_BOUNDARY, whatever it holds, and names it to be logged", () => {
    expect(serverSettingsFromEnv(base()).ignored).toEqual([]);
    for (const value of ["landlock", "none", "docker"]) {
      const settings = serverSettingsFromEnv({
        ...base(),
        SIFT_RUN_BOUNDARY: value,
        SIFT_PUBLIC_URL: "https://sift.example.com",
        SIFT_LISTEN_ADDRESS: "0.0.0.0",
      });
      expect(settings.ignored).toEqual(["SIFT_RUN_BOUNDARY"]);
    }
  });

  it("lists the effort, with its default, in sift serve --help", () => {
    const effort = SERVER_VARIABLES.find((variable) => variable.name === "SIFT_AGENT_EFFORT");
    expect(effort).toMatchObject({ value: "medium" });
    expect(effort?.about).toContain("low, medium, high");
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
      [{ SIFT_AGENT_PROVIDER: "gpt" }, "SIFT_AGENT_PROVIDER must be claude-api"],
      [{ SIFT_AGENT_PROVIDER: "constructor" }, "SIFT_AGENT_PROVIDER must be claude-api"],
      [{ SIFT_AGENT_PROVIDER: "toString" }, "SIFT_AGENT_PROVIDER must be claude-api"],
      [{ SIFT_AGENT_MODEL: "two words" }, "SIFT_AGENT_MODEL must be a model name"],
      [{ SIFT_AGENT_EFFORT: "max" }, 'SIFT_AGENT_EFFORT must be low, medium, high (got "max")'],
      [{ SIFT_AGENT_EFFORT: "Medium" }, "SIFT_AGENT_EFFORT must be low, medium, high"],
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

/** The model of a run: it submits the sample's triage, then says it is done. */
const submitsTheSample = () =>
  fakeAnthropic({
    steps: [{ calls: [{ name: "submit", input: { triage: sampleTriage } }] }, { text: "Triaged." }],
  });

describe("sift serve", () => {
  let dir: string;
  let anthropic: FakeAnthropic;
  let fake: FakeApp;
  let github: FakeGitHub;
  let lines: string[];
  let running: Running | null;
  /** The session cookie of the person signed in, "name=value". */
  let cookie: string;

  beforeEach(async () => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), "sift-serve-")));
    sampleSource(dir, [88]);
    anthropic = submitsTheSample();
    fake = new FakeApp();
    github = fake.person("alice", [{ id: 99, account: "acme", type: "Organization" }]);
    github.pulls = [snapshot(88, { headSha: HEAD, headRef: "feature/88", baseRef: "main" })];
    github.fullOver = { changedFiles: 11 };
    github.baseSha = MAIN;
    lines = [];
    running = null;
    cookie = "";
  });

  afterEach(async () => {
    await running?.close();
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
      provider: (settings) =>
        claudeApiProvider({
          credential: { kind: "api-key", key: settings.apiKey ?? "" },
          fetch: anthropic.fetch,
          maxRetries: 0,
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

  it("runs triage through the Anthropic API from its own process, and keeps the key out of every file and log line", async () => {
    await startServe();
    const settings = (await (await call("/api/settings")).json()) as SettingsResponse;
    expect(settings).toMatchObject({
      source: "environment",
      configFile: null,
      provider: "claude-api",
      providerLabel: "Claude API",
      providerTested: true,
      credential: "api-key",
      model: "claude-haiku-5-5",
      agentTool: false,
      names: { model: "SIFT_AGENT_MODEL", timeoutMinutes: "SIFT_TRIAGE_TIMEOUT_MINUTES" },
      check: { ok: true, account: "API key" },
    });
    expect(JSON.stringify(settings)).not.toContain(KEY);

    const asked = await call("/api/repos/acme/shop/pulls/88/triage", {
      method: "POST",
      headers: { origin: "http://127.0.0.1:7999" },
    });
    expect(asked.status).toBe(202);
    expect((await waitForRun()).lastRun?.status).toBe("succeeded");
    await running?.triage.idle();

    // No tool was started, so the run has no folder for a tool's own files.
    const run = join(realpathSync(join(dir, "data")), "runs", "1");
    expect(readdirSync(run).sort()).toEqual(["input", "log", "out", "skill"]);
    // The key went to the API from Sift's own process.
    expect(anthropic.messages()).toHaveLength(2);
    expect(JSON.stringify(anthropic.messages()[0]?.headers)).toContain(KEY);

    // The token counts the API reported are stored with the run.
    const usage = running?.store.sqlite
      .prepare("select usage from triage_runs order by id desc limit 1")
      .get() as { usage: string };
    expect(JSON.parse(usage.usage).raw.api).toMatchObject({ requests: 2 });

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
    });
    expect(events.filter((line) => line.event === "sift.warning")).toEqual([]);
    expect(events.find((line) => line.event === "run.finished")).toMatchObject({
      status: "succeeded",
    });

    // No secret in any line of the log, nor in any file under the data directory:
    // not the key, not the App's, not alice's tokens.
    const secrets = [
      KEY,
      CLIENT_SECRET,
      ENCRYPTION_KEY,
      ...fake.tokens.keys(),
      ...fake.refreshTokens.keys(),
    ];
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

  it("starts with SIFT_RUN_BOUNDARY set, and says in one line of its log that it is ignored", async () => {
    await startServe({ SIFT_RUN_BOUNDARY: "landlock" });
    const warnings = lines
      .map((line) => JSON.parse(line) as Record<string, string>)
      .filter((line) => line.event === "sift.warning");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toMatch(/^SIFT_RUN_BOUNDARY is set and no longer used/);
  });

  it("runs Copilot through its SDK on a token of the App made for each run, with only the Copilot permission", async () => {
    const copilot = fakeCopilot({
      rounds: [
        {
          turns: [
            { calls: [{ name: "submit", args: { triage: sampleTriage } }] },
            { text: "Done." },
          ],
        },
      ],
    });
    const tokens: (string | null)[] = [];
    await startServe(
      { SIFT_AGENT_PROVIDER: "copilot-sdk", ANTHROPIC_API_KEY: "" },
      {
        provider: (_settings, runToken) =>
          copilotSdkProvider({
            runToken: async () => {
              const token = await (runToken ?? (() => Promise.reject(new Error("none"))))();
              tokens.push(token);
              return token;
            },
            sdk: copilot.sdk,
            env: { PATH: "/usr/bin:/bin" },
          }),
      },
    );
    const settings = (await (await call("/api/settings")).json()) as SettingsResponse;
    expect(settings).toMatchObject({
      provider: "copilot-sdk",
      providerLabel: "GitHub Copilot SDK",
      providerTested: false,
      credential: "organization",
      model: "claude-haiku-5.5",
      effort: "medium",
      agentTool: false,
      check: { ok: true, account: "Each repository's organization, through Sift's GitHub App" },
    });

    const ask = () =>
      call("/api/repos/acme/shop/pulls/88/triage", {
        method: "POST",
        headers: { origin: "http://127.0.0.1:7999" },
      });
    expect((await ask()).status).toBe(202);
    expect((await waitForRun()).lastRun?.status).toBe("succeeded");
    await running?.triage.idle();

    expect(tokens).toHaveLength(1);
    const copilotTokens = fake.installationTokens.filter(
      (made) => JSON.stringify(made.permissions) === '{"organization_copilot_requests":"read"}',
    );
    expect(copilotTokens.map((made) => made.token)).toEqual(tokens);
    // The run's runtime had that token, and no Anthropic key was asked for.
    const runTokens = copilot.clients
      .map((client) => (client.github as { token?: string }).token)
      .filter(Boolean);
    expect(runTokens).toEqual(tokens);
    const events = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events.find((line) => line.event === "sift.started")).toMatchObject({
      provider: "copilot-sdk",
      model: "claude-haiku-5.5",
      effort: "medium",
      credential: "organization",
    });
  });

  it("makes a fresh installation token whenever one is asked for that way, and keeps it for nobody else", async () => {
    const app = fake.app(serverSettingsFromEnv(env()).signIn ?? undefined);
    const copilot = {
      permissions: { organization_copilot_requests: "read" },
      organizationOnly: true,
    };
    const first = await app.installationToken("acme", "shop", { ...copilot, fresh: true });
    const second = await app.installationToken("acme", "shop", { ...copilot, fresh: true });
    expect(first).not.toBe(second);
    // A token kept for reuse is not one of the fresh ones.
    const kept = await app.installationToken("acme", "shop", copilot);
    expect([first, second]).not.toContain(kept);
    expect(await app.installationToken("acme", "shop", copilot)).toBe(kept);
    expect(fake.installationTokens).toHaveLength(3);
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

  it("reads a wrong key as the key's fault, on the settings page and for a run", async () => {
    anthropic = fakeAnthropic({
      steps: [
        { error: { status: 401, type: "authentication_error", message: "invalid x-api-key" } },
      ],
      models: { status: 401, type: "authentication_error" },
    });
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
