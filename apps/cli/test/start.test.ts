import { fakeProvider } from "@sift/agent";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HealthResponse } from "@sift/api-types";
import { getTableName, isTable } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, DEFAULT_PORT, defaultConfig } from "../src/config.ts";
import * as schema from "../src/db/schema.ts";
import { resolveDataDir } from "../src/paths.ts";
import { CONTENT_SECURITY_POLICY, createApp } from "../src/server.ts";
import { personFrom } from "../src/people.ts";
import { Inbox } from "../src/inbox.ts";
import { PullRequestDetails } from "../src/pull-request-detail.ts";
import { start, StartError, VERSION, type Running } from "../src/start.ts";
import { fakeAccess } from "./fake-github.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sift-test-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A folder that looks like a built web app. */
function fakeWebDir(): string {
  const dir = join(tempDir(), "web");
  mkdirSync(join(dir, "assets"), { recursive: true });
  writeFileSync(join(dir, "index.html"), "<!doctype html><title>Sift</title><div id=root></div>");
  writeFileSync(join(dir, "assets", "app-abc123.js"), "console.log('sift')");
  writeFileSync(join(dir, "..", "secret.txt"), "not for the browser");
  return dir;
}

async function startTemp(options: Partial<Parameters<typeof start>[0]> = {}): Promise<Running> {
  const running = await start({
    dataDir: join(tempDir(), "data"),
    port: 0,
    webDir: fakeWebDir(),
    access: fakeAccess().access,
    // Never the person's own agent tool.
    triage: { providers: () => fakeProvider({ rounds: [] }) },
    ...options,
  });
  cleanups.push(() => running.close());
  return running;
}

describe("start", () => {
  it("creates the data directory, default settings and the database on first run", async () => {
    const running = await startTemp();
    expect(running.firstRun).toBe(true);
    expect(running.config).toEqual(defaultConfig());
    expect(running.config).toMatchObject({
      port: DEFAULT_PORT,
      openBrowser: true,
      agent: { provider: "claude", model: null },
      triage: { auto: false, timeoutMinutes: 20 },
      sync: { intervalMinutes: 3 },
    });
    expect(JSON.parse(readFileSync(running.paths.configFile, "utf8"))).toEqual(defaultConfig());
    expect(existsSync(running.paths.databaseFile)).toBe(true);
    expect(statSync(running.paths.dataDir).mode & 0o077).toBe(0);
  });

  it("answers on the health endpoint with the version and the database state", async () => {
    const running = await startTemp();
    const response = await fetch(`${running.url}/api/health`);
    expect(response.status).toBe(200);
    const health = (await response.json()) as HealthResponse;
    expect(health).toEqual({
      status: "ok",
      version: VERSION,
      database: { status: "ok", path: running.paths.databaseFile, migrations: 2, error: null },
    });
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("creates every table of the schema", async () => {
    const running = await startTemp();
    const expected = Object.values(schema).filter(isTable).map(getTableName).sort();
    expect(expected).toEqual([
      "decision_responses",
      "diffs",
      "draft_comments",
      "inbox_entries",
      "prefs",
      "pull_requests",
      "repos",
      "review_marks",
      "saved_views",
      "sessions",
      "tracked_repos",
      "triage_runs",
      "triages",
    ]);
    const rows = running.store.sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%'",
      )
      .all() as { name: string }[];
    expect(rows.map((row) => row.name).sort()).toEqual(expected);
    // The migration has every column the schema declares.
    for (const table of Object.values(schema).filter(isTable)) {
      expect(running.store.db.select().from(table).all()).toEqual([]);
    }
  });

  it("stores and reads back rows, with foreign keys enforced", async () => {
    const { store } = await startTemp();
    const [repo] = store.db
      .insert(schema.repos)
      .values({ owner: "acme", name: "shop" })
      .returning()
      .all();
    expect(repo).toMatchObject({
      id: 1,
      owner: "acme",
      name: "shop",
      clonePath: null,
    });
    expect(repo?.createdAt).toBeInstanceOf(Date);
    expect(() =>
      store.db
        .insert(schema.diffs)
        .values({ pullRequestId: 999, headSha: "abc", content: "" })
        .run(),
    ).toThrow(/FOREIGN KEY/);
    expect(() =>
      store.db.insert(schema.repos).values({ owner: "acme", name: "shop" }).run(),
    ).toThrow(/UNIQUE/);
  });

  it("keeps existing settings and data on the next run", async () => {
    const dataDir = join(tempDir(), "data");
    const first = await start({ dataDir, port: 0, webDir: fakeWebDir() });
    first.store.db.insert(schema.repos).values({ owner: "acme", name: "shop" }).run();
    await first.close();

    const edited = JSON.stringify({ port: 0, openBrowser: false, future: { setting: 1 } });
    writeFileSync(first.paths.configFile, edited);

    const second = await start({ dataDir, webDir: fakeWebDir() });
    cleanups.push(() => second.close());
    expect(second.firstRun).toBe(false);
    expect(second.config).toMatchObject({
      port: 0,
      openBrowser: false,
      agent: { provider: "claude" },
      future: { setting: 1 },
    });
    expect(readFileSync(second.paths.configFile, "utf8")).toBe(edited);
    expect(second.store.db.select().from(schema.repos).all()).toHaveLength(1);
    const health = (await (await fetch(`${second.url}/api/health`)).json()) as HealthResponse;
    expect(health.database.migrations).toBe(2);
  });

  it("refreshes the inbox by itself when told to poll", async () => {
    const { github, access } = fakeAccess();
    await startTemp({ access });
    expect(github.calls).toEqual([]);
    const running = await startTemp({ access, poll: true });
    await expect.poll(() => github.calls).toContain("snapshots");
    const response = await fetch(`${running.url}/api/inbox`);
    expect(await response.json()).toMatchObject({ viewer: { login: "dnovak" }, rows: [] });
  });

  it("refuses settings it cannot use, naming the file", async () => {
    const dataDir = tempDir();
    writeFileSync(join(dataDir, "config.json"), "{ not json");
    await expect(start({ dataDir, port: 0 })).rejects.toThrow(ConfigError);
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ port: "eighty" }));
    await expect(start({ dataDir, port: 0 })).rejects.toThrow(
      /config\.json has settings Sift cannot use/,
    );
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({ agent: { effort: "max" } }));
    await expect(start({ dataDir, port: 0 })).rejects.toThrow(
      /agent\.effort: must be low, medium, high/,
    );
  });

  it("says so when the port is taken", async () => {
    const blocker = createServer();
    const port = await new Promise<number>((resolve) =>
      blocker.listen(0, "127.0.0.1", () => resolve((blocker.address() as { port: number }).port)),
    );
    cleanups.push(() => new Promise<void>((resolve) => blocker.close(() => resolve())));
    const attempt = start({ dataDir: join(tempDir(), "data"), port, webDir: fakeWebDir() });
    await expect(attempt).rejects.toThrow(StartError);
    await expect(attempt).rejects.toThrow(`Port ${port} is already in use`);
  });
});

describe("serving the web app", () => {
  it("serves index.html at the root and at client-side routes", async () => {
    const running = await startTemp();
    for (const path of [
      "/",
      "/acme/shop/pull/88",
      "/acme/shop/pull/88/files",
      "/acme/shop.js/pull/1",
    ]) {
      const response = await fetch(running.url + path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toMatch(/^text\/html; charset=utf-8$/i);
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expect(await response.text()).toContain("<div id=root>");
    }
  });

  it("tells the browser to load nothing from anywhere else", async () => {
    const running = await startTemp();
    for (const path of ["/", "/acme/shop/pull/88", "/assets/app-abc123.js", "/api/health"]) {
      const policy = (await fetch(running.url + path)).headers.get("content-security-policy");
      expect(policy, path).toBe(CONTENT_SECURITY_POLICY);
    }
    const rules = new Map(
      CONTENT_SECURITY_POLICY.split("; ").map((rule) => {
        const [name = "", ...values] = rule.split(" ");
        return [name, values];
      }),
    );
    for (const name of ["default-src", "script-src", "img-src", "font-src", "connect-src"]) {
      expect(rules.get(name), name).toEqual(["'self'"]);
    }
    for (const name of ["frame-src", "object-src", "media-src"]) {
      expect(rules.get(name), name).toEqual(["'none'"]);
    }
  });

  it("serves built assets with a long cache time, and 404 for a missing one", async () => {
    const running = await startTemp();
    const asset = await fetch(`${running.url}/assets/app-abc123.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect(await asset.text()).toBe("console.log('sift')");
    expect((await fetch(`${running.url}/assets/missing.js`)).status).toBe(404);
  });

  it("serves nothing outside the web app's folder", async () => {
    const running = await startTemp();
    for (const path of [
      "/..%2fsecret.txt",
      "/assets/..%2f..%2fsecret.txt",
      "/%2e%2e%2fsecret.txt",
    ]) {
      const response = await fetch(running.url + path);
      expect(await response.text()).not.toContain("not for the browser");
    }
  });

  it("explains itself when the web app is not built", async () => {
    const running = await startTemp({ webDir: join(tempDir(), "missing") });
    const response = await fetch(running.url);
    expect(response.status).toBe(503);
    expect(await response.text()).toContain("pnpm build");
  });
});

describe("the API", () => {
  it("answers unknown API paths with JSON, not with the web app", async () => {
    const running = await startTemp();
    const response = await fetch(`${running.url}/api/nope`);
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Not found" });
    expect((await fetch(`${running.url}/api/health`, { method: "POST" })).status).toBe(404);
  });

  it("only answers requests addressed to this machine", async () => {
    const running = await startTemp();
    const { access } = fakeAccess();
    const { store } = running;
    const app = createApp({
      version: VERSION,
      store,
      webDir: fakeWebDir(),
      person: personFrom(
        store,
        access,
        new Inbox(store, access),
        new PullRequestDetails(store, access),
      ),
      triage: running.triage,
    });
    // An unknown path: 404 when the host is right, 403 before that.
    const ask = (host: string) => app.request("/api/nope", { headers: { host } });
    expect((await ask("localhost:7438")).status).toBe(404);
    expect((await ask("127.0.0.1:7438")).status).toBe(404);
    expect((await ask("[::1]:7438")).status).toBe(404);
    expect((await ask("sift.example.com")).status).toBe(403);
    expect((await ask("localhost.example.com:7438")).status).toBe(403);
    expect((await app.request("/api/nope")).status).toBe(403);
    // A load balancer's health probe uses its own name for Sift.
    const probe = await app.request("/api/health", { headers: { host: "10.0.0.4:7438" } });
    expect(probe.status).toBe(200);
    // It names no file: any website can send it through a name that points here.
    const health = (await probe.json()) as HealthResponse;
    expect(health.database.path).toBeNull();
    const local = (await (
      await app.request("/api/health", { headers: { host: "localhost:7438" } })
    ).json()) as HealthResponse;
    expect(local.database.path).not.toBeNull();
  });
});

describe("resolveDataDir", () => {
  it("prefers the flag, then SIFT_DATA_DIR, then ~/.sift", () => {
    expect(resolveDataDir("/tmp/a", { SIFT_DATA_DIR: "/tmp/b" })).toBe("/tmp/a");
    expect(resolveDataDir(undefined, { SIFT_DATA_DIR: "/tmp/b" })).toBe("/tmp/b");
    expect(resolveDataDir(undefined, {})).toBe(join(homedir(), ".sift"));
    expect(resolveDataDir("relative/dir", {})).toBe(join(process.cwd(), "relative/dir"));
  });
});

describe("the sift command", () => {
  const bin = fileURLToPath(new URL("../bin/sift.js", import.meta.url));

  it("starts from the command line, answers, and stops on Ctrl+C", async () => {
    const dataDir = join(tempDir(), "data");
    const child = spawn(process.execPath, [bin, "--port", "0", "--no-open", "--no-poll"], {
      env: { ...process.env, SIFT_DATA_DIR: dataDir },
      stdio: ["ignore", "pipe", "pipe"],
    });
    cleanups.push(() => void child.kill("SIGKILL"));
    let output = "";
    let errors = "";
    child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`sift did not start:\n${output}\n${errors}`)),
        15_000,
      );
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const match = /running at (http:\/\/localhost:\d+)/.exec(output);
        if (match?.[1]) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.once("exit", (code) =>
        reject(new Error(`sift exited with ${code}:\n${output}\n${errors}`)),
      );
    });

    const health = (await (await fetch(`${url}/api/health`)).json()) as HealthResponse;
    expect(health.status).toBe("ok");
    expect(health.database.path).toBe(join(dataDir, "sift.db"));
    expect(output).toContain(`Created ${join(dataDir, "config.json")} with default settings.`);

    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    child.kill("SIGINT");
    expect(await exited).toBe(0);
    expect(errors).toBe("");
  }, 20_000);

  it("rejects a bad option with exit code 2", async () => {
    const child = spawn(process.execPath, [bin, "--port", "banana"], { stdio: "pipe" });
    let errors = "";
    child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    const code = await new Promise<number | null>((resolve) => child.once("exit", resolve));
    expect(code).toBe(2);
    expect(errors).toContain("--port needs a number");
  });
});
