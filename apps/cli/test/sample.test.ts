import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  DecisionResponse,
  InboxResponse,
  PrDetail,
  SessionResponse,
  Triage,
} from "@sift/api-types";
import { findFile, parseDiff, resolveRange } from "@sift/diff";
import { validateTriage } from "@sift/validator";
import { afterEach, describe, expect, it, vi } from "vitest";
import { triages } from "../src/db/schema.ts";
import { createSampleClient, readSample, SAMPLE_HEAD } from "../src/sample-github.ts";
import { UNUSUAL_HEAD, unusualTriage } from "../src/sample-unusual.ts";
import { startSample, type SampleOptions } from "../src/sample.ts";
import { start, StartError, type Running } from "../src/start.ts";
import { fakeAccess } from "./fake-github.ts";

const cleanups: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "sift-test-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function sample(options: SampleOptions = {}): Promise<Running> {
  const running = await startSample({ port: 0, ...options });
  cleanups.push(() => running.close());
  return running;
}

async function get<T>(running: Running, path: string): Promise<T> {
  const response = await fetch(`${running.url}/api${path}`);
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}

const pull = (running: Running, number: number) =>
  get<PrDetail>(running, `/repos/acme/shop/pulls/${number}`);

async function inbox(running: Running): Promise<InboxResponse> {
  await expect
    .poll(async () => (await get<InboxResponse>(running, "/inbox")).syncedAt)
    .not.toBeNull();
  return get<InboxResponse>(running, "/inbox");
}

describe("sample mode", () => {
  it("says that it shows sample data", async () => {
    const session = await get<SessionResponse>(await sample(), "/session");
    expect(session).toEqual({
      viewer: { login: "dnovak", avatarUrl: null },
      tokenSource: null,
      mode: "local",
      installations: null,
      installUrl: null,
      sample: true,
      problem: null,
    });
    const real = await start({ dataDir: tempDir(), port: 0, access: fakeAccess().access });
    cleanups.push(() => real.close());
    expect(await get(real, "/session")).toMatchObject({ tokenSource: "gh", sample: false });
  });

  it("has every state in the inbox", async () => {
    const { rows } = await inbox(await sample());
    const states = rows
      .map(({ number, triage, decisions }) => ({
        number,
        tier: triage.summary?.tier ?? null,
        stale: triage.stale,
        active: triage.activeRun?.status ?? null,
        last: triage.lastRun?.status ?? null,
        decisions,
      }))
      .sort((a, b) => a.number - b.number);
    const none = { tier: null, stale: false, active: null, last: null, decisions: null };
    const triaged = { ...none, tier: "high", last: "succeeded" };
    expect(states).toEqual([
      { ...triaged, number: 88, decisions: { total: 6, answered: 1 } },
      { ...triaged, number: 89, decisions: { total: 6, answered: 0 } },
      { ...none, number: 90 },
      // The run was for the older commit.
      { ...triaged, number: 91, stale: true, last: null, decisions: { total: 6, answered: 0 } },
      { ...none, number: 92, active: "running" },
      { ...none, number: 93, last: "failed" },
      { ...triaged, number: 94, decisions: { total: 7, answered: 0 } },
    ]);
  });

  it("serves the triaged pull requests with the two triages of the fixture", async () => {
    const running = await sample();
    for (const [number, file] of [
      [88, "sift-triage.json"],
      [89, "sift-triage.agent.json"],
    ] as const) {
      const pr = await pull(running, number);
      expect(pr.triage?.triage).toEqual(JSON.parse(readSample(file)) as Triage);
      expect(pr.triage?.diff).toMatchObject({ headSha: SAMPLE_HEAD, partial: null });
      expect(pr.triage?.diff.files).toHaveLength(11);
      expect(pr.liveDiff).toBeNull();
    }
  });

  it("gives the triaged pull request what real ones have", async () => {
    const pr = await pull(await sample(), 88);
    const answers = pr.triage?.responses.map(
      ({ decisionId, role, answer, userLogin }): Partial<DecisionResponse> => ({
        decisionId,
        role,
        answer,
        userLogin,
      }),
    );
    expect(answers).toEqual([
      { decisionId: "d1", role: "reviewer", answer: "agree", userLogin: "dnovak" },
    ]);
    expect(pr.viewedFiles).toEqual(["locales/de.json"]);
    expect(pr.triage?.viewedSteps).toEqual(["s1"]);
    expect(pr.reviews.approvedBy.map((u) => u.login)).toEqual(["lena-b"]);
    expect(pr.comments.map((c) => c.review)).toEqual([null, "approved"]);
    expect(pr.threads.map((t) => [t.isResolved, t.isOutdated])).toEqual([
      [false, false],
      [true, false],
      [false, true],
    ]);
  });

  it("places the review threads on changed lines of the current diff", async () => {
    const running = await sample();
    for (const number of [88, 91, 94]) {
      const pr = await pull(running, number);
      const diff = pr.liveDiff ?? pr.triage?.diff;
      for (const thread of pr.threads) {
        if (thread.line === null) {
          expect(thread.isOutdated).toBe(true);
          continue;
        }
        const file = diff?.files.find((f) => f.path === thread.path);
        const range = file && resolveRange(file, thread.side, thread.line, thread.line);
        expect(range?.ok && range.lines.some((line) => line.kind !== "context")).toBe(true);
      }
    }
  });

  it("serves a stale triage with a newer diff whose lines have moved", async () => {
    const pr = await pull(await sample(), 91);
    expect(pr.triageState).toMatchObject({ stale: true, summary: { headSha: SAMPLE_HEAD } });
    expect(pr.head.sha).not.toBe(SAMPLE_HEAD);
    expect(pr.liveDiff?.headSha).toBe(pr.head.sha);
    expect(pr.triage?.diff.headSha).toBe(SAMPLE_HEAD);
    const line = (files: PrDetail["liveDiff"]) => {
      const file = files?.files.find((f) => f.path === "src/invoices/renderInvoice.ts");
      const range = file && resolveRange(file, "RIGHT", 7, 7);
      return range?.ok ? range.lines.map((l) => l.text.trim()) : null;
    };
    expect(line(pr.triage?.diff ?? null)).toEqual([
      "const totals = computeTotals(order.basket, order.coupon);",
    ]);
    expect(line(pr.liveDiff)).toEqual([
      "// Follows today's rules, not those of the day the order was placed.",
    ]);
  });

  it("serves a pull request with files without lines and anchors on removed lines", async () => {
    const pr = await pull(await sample(), 94);
    expect(pr.triage?.triage).toEqual(
      unusualTriage(JSON.parse(readSample("sift-triage.json")) as Triage),
    );
    expect(pr.triage?.diff.headSha).toBe(UNUSUAL_HEAD);
    expect(pr.liveDiff).toBeNull();
    const files = pr.triage?.diff.files ?? [];
    expect(files).toHaveLength(pr.changedFiles);
    const total = (key: "additions" | "deletions") => files.reduce((n, f) => n + f[key], 0);
    expect([total("additions"), total("deletions")]).toEqual([pr.additions, pr.deletions]);
    expect(files.filter((f) => f.hunks.length === 0).map((f) => f.path)).toEqual([
      "docs/free-shipping.png",
      "docs/returns.md",
      "scripts/release.sh",
    ]);
    expect(pr.triage?.triage.decisions.at(-1)?.anchors.map((a) => a.side)).toEqual([
      "LEFT",
      "LEFT",
    ]);
  });

  it("serves the states without a triage with the live diff", async () => {
    const running = await sample();
    const states = await Promise.all([90, 92, 93].map((number) => pull(running, number)));
    for (const pr of states) {
      expect(pr.triage).toBeNull();
      expect(pr.triageState.summary).toBeNull();
      expect(pr.liveDiff?.files).toHaveLength(11);
    }
    expect(states.map((pr) => pr.triageState.activeRun?.status)).toEqual([
      undefined,
      "running",
      undefined,
    ]);
    expect(states[2]?.triageState.lastRun?.error).toMatch(/20 minutes/);
  });

  it("has no other pull request and no other repository", async () => {
    const running = await sample();
    const status = async (path: string, method = "GET") =>
      (await fetch(`${running.url}/api/repos/${path}`, { method })).status;
    expect(await status("acme/shop/pulls/1")).toBe(404);
    expect(await status("acme/other/pulls/88")).toBe(404);
    expect(await status("acme/other/tracked", "PUT")).toBe(404);
  });

  it("connects to nothing but this machine", async () => {
    // Every connection of the process goes through here, fetch included.
    const connect = vi.spyOn(Socket.prototype, "connect");
    const running = await sample({ poll: true });
    const { rows } = await inbox(running);
    expect(rows).toHaveLength(7);
    for (const { number } of rows) await pull(running, number);
    const hosts = connect.mock.calls.map((args: unknown[]) => JSON.stringify(args));
    expect(hosts.length).toBeGreaterThan(0);
    for (const host of hosts) expect(host).toMatch(/localhost|127\.0\.0\.1/);
  });
});

describe("the files of the sample", () => {
  it("are the ones each diff is of, at every commit a pull request shows", async () => {
    const running = await sample();
    for (const number of [88, 91, 94]) {
      const { liveDiff, triage } = await pull(running, number);
      for (const diff of [liveDiff, triage?.diff ?? null]) {
        if (!diff) continue;
        for (const file of diff.files) {
          if (file.hunks.length === 0 || file.status === "deleted") continue;
          const { lines } = await get<{ lines: string[] }>(
            running,
            `/repos/acme/shop/commits/${diff.headSha}/file?path=${encodeURIComponent(file.path)}`,
          );
          let last = 0;
          for (const { newLine, text } of file.hunks.flatMap((hunk) => hunk.lines)) {
            if (newLine === null) continue;
            expect(lines[newLine - 1], `${file.path}:${newLine}`).toBe(text);
            last = newLine;
          }
          expect(lines.length).toBeGreaterThanOrEqual(last);
        }
      }
    }
  });

  it("are not found at a commit the sample does not have, or when deleted", async () => {
    const running = await sample();
    const file = (sha: string, path: string) =>
      fetch(`${running.url}/api/repos/acme/shop/commits/${sha}/file?path=${path}`);
    expect((await file("a".repeat(40), "docs/pricing.md")).status).toBe(404);
    expect((await file(UNUSUAL_HEAD, "src/checkout/ShippingNotice.tsx")).status).toBe(404);
    expect((await file(SAMPLE_HEAD, "docs/none.md")).status).toBe(404);
  });
});

describe("the data of sample mode", () => {
  it("goes to a temporary folder that is removed at the end", async () => {
    vi.stubEnv("SIFT_DATA_DIR", tempDir());
    cleanups.push(() => void vi.unstubAllEnvs());
    const running = await startSample({ port: 0 });
    const { dataDir } = running.paths;
    expect(dataDir.startsWith(tmpdir())).toBe(true);
    expect(existsSync(join(process.env.SIFT_DATA_DIR ?? "", "sift.db"))).toBe(false);
    expect(existsSync(running.paths.databaseFile)).toBe(true);
    await running.close();
    expect(existsSync(dataDir)).toBe(false);
  });

  it("is kept in a named folder, and not stored twice", async () => {
    const dataDir = join(tempDir(), "kept");
    for (let i = 0; i < 2; i++) {
      const running = await startSample({ port: 0, dataDir });
      expect(running.store.db.select().from(triages).all()).toHaveLength(4);
      expect((await pull(running, 88)).triage?.responses).toHaveLength(1);
      await running.close();
    }
    expect(existsSync(join(dataDir, "sift.db"))).toBe(true);
  });

  it("is not mixed with a person's own data", async () => {
    const dataDir = join(tempDir(), "own");
    await (await start({ dataDir, port: 0, access: fakeAccess().access })).close();
    const attempt = startSample({ port: 0, dataDir });
    await expect(attempt).rejects.toThrow(StartError);
    await expect(attempt).rejects.toThrow(/not sample data/);
    expect(existsSync(join(dataDir, "sift.db"))).toBe(true);
  });
});

describe("the sample diff", () => {
  it("with unusual files has a triage that the validator accepts", async () => {
    const { text } = await createSampleClient().diff("acme", "shop", 94);
    const triage = unusualTriage(JSON.parse(readSample("sift-triage.json")) as Triage);
    expect(validateTriage(triage, text)).toMatchObject({ ok: true });
  });

  it("of the newer commit has the counts its hunk headers state", async () => {
    const { text } = await createSampleClient().diff("acme", "shop", 91);
    const diff = parseDiff(text);
    const total = (key: "additions" | "deletions") =>
      diff.files.reduce((sum, file) => sum + file[key], 0);
    expect([total("additions"), total("deletions")]).toEqual([108, 7]);
    const file = findFile(diff, "src/invoices/renderInvoice.ts");
    for (const hunk of file?.hunks ?? []) {
      expect(hunk.lines.filter((l) => l.newLine !== null)).toHaveLength(hunk.newLines);
      expect(hunk.lines.filter((l) => l.oldLine !== null)).toHaveLength(hunk.oldLines);
      expect(hunk.lines.find((l) => l.newLine !== null)?.newLine).toBe(hunk.newStart);
    }
  });
});

describe("sift --sample", () => {
  const bin = fileURLToPath(new URL("../bin/sift.js", import.meta.url));

  it("starts without a token and does not ask gh for one", async () => {
    const dir = tempDir();
    const asked = join(dir, "gh-was-asked");
    writeFileSync(join(dir, "gh"), `#!/bin/sh\ntouch "${asked}"\nexit 1\n`);
    chmodSync(join(dir, "gh"), 0o755);
    const { GITHUB_TOKEN: _one, GH_TOKEN: _two, SIFT_DATA_DIR: _dir, ...env } = process.env;
    const child = spawn(process.execPath, [bin, "--sample", "--port", "0", "--no-open"], {
      env: { ...env, PATH: `${dir}:${env.PATH ?? ""}` },
      stdio: ["ignore", "pipe", "pipe"],
    });
    cleanups.push(() => void child.kill("SIGKILL"));
    let output = "";
    let errors = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
    await expect.poll(() => output, { timeout: 15_000 }).toContain("Press Ctrl+C");
    const url = /http:\/\/localhost:\d+/.exec(output)?.[0] ?? "";
    expect(output).toContain("Showing sample data");
    const dataDir = /^Data: (.+)$/m.exec(output)?.[1] ?? "";
    expect(existsSync(dataDir)).toBe(true);

    const session = (await (await fetch(`${url}/api/session`)).json()) as SessionResponse;
    expect(session).toMatchObject({ sample: true, problem: null });
    expect((await fetch(`${url}/api/repos/acme/shop/pulls/88`)).status).toBe(200);
    expect(existsSync(asked)).toBe(false);

    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    child.kill("SIGINT");
    expect(await exited).toBe(0);
    expect(errors).toBe("");
    expect(existsSync(dataDir)).toBe(false);
  }, 20_000);
});
