// The boundary around the agent tool's process: what the launcher is asked
// for, what a host that cannot set it up is told, and that a round starts
// through it. The launcher itself is tried on Linux by scripts/boundary.

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  claudeProvider,
  landlockBoundary,
  noBoundary,
  runGrants,
  type Boundary,
  type BoundaryGrants,
} from "../src/index.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sift-boundary-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A launcher that answers --probe with these lines and this exit code. */
function launcher(lines: string[], code: number): string {
  const file = join(dir, "sift-boundary");
  writeFileSync(
    file,
    `#!/bin/sh\nprintf '%s\\n' ${lines.map((l) => `'${l}'`).join(" ")}\nexit ${code}\n`,
  );
  chmodSync(file, 0o755);
  return file;
}

const session = {
  cwd: "/data/runs/4/checkout",
  readDirs: ["/data/runs/4/input", "/data/runs/4/out", "/data/runs/4/skill"],
  writeFile: "/data/runs/4/out/sift-triage.json",
  home: { dir: "/data/runs/4/home", tmp: "/data/runs/4/tmp" },
  toolServer: {
    name: "sift",
    url: "http://127.0.0.1:4001/mcp",
    headers: {},
    tools: ["validate"],
    fileToolCheck: { url: "http://127.0.0.1:4001/hook", headers: {} },
  },
};

describe("what a run is granted", () => {
  it("is its folders, its own home to write, and the ports of Sift's tool server and key proxy", () => {
    expect(runGrants(session, ["http://127.0.0.1:4002"])).toEqual({
      read: [session.cwd, ...session.readDirs],
      write: ["/data/runs/4/out", "/data/runs/4/home", "/data/runs/4/tmp"],
      connect: [4001, 4001, 4002],
    });
    // On the person's own login the tool keeps its own home, which no boundary surrounds.
    expect(runGrants({ ...session, home: undefined, toolServer: undefined })).toEqual({
      read: [session.cwd, ...session.readDirs],
      write: ["/data/runs/4/out"],
      connect: [],
    });
  });
});

describe("no boundary", () => {
  it("starts the command as it is", async () => {
    expect(noBoundary.wrap("claude", ["-p"], runGrants(session))).toEqual({
      command: "claude",
      args: ["-p"],
    });
    expect(await noBoundary.check()).toEqual({ ok: true, detail: null });
  });
});

describe("the Landlock boundary", () => {
  it("starts the command through the launcher, with the system to read and the grants", () => {
    const boundary = landlockBoundary({ launcher: "/app/sift-boundary" });
    const start = boundary.wrap(
      "claude",
      ["-p", "--model", "m"],
      runGrants(session, ["http://127.0.0.1:4002"]),
    );
    expect(start.command).toBe("/app/sift-boundary");
    const split = start.args.indexOf("--");
    expect(start.args.slice(split + 1)).toEqual(["claude", "-p", "--model", "m"]);
    const flags = start.args.slice(0, split);
    const of = (flag: string) => flags.filter((_, i) => flags[i - 1] === flag);
    expect(of("--ro")).toEqual([
      "/usr",
      "/bin",
      "/sbin",
      "/lib",
      "/lib64",
      "/etc",
      "/proc",
      "/dev",
      session.cwd,
      ...session.readDirs,
    ]);
    expect(of("--rw")).toEqual([
      "/dev/null",
      "/data/runs/4/out",
      "/data/runs/4/home",
      "/data/runs/4/tmp",
    ]);
    expect(of("--connect")).toEqual(["4001", "4002"]);
    expect(flags).not.toContain("--open-network");
    // Nothing of the data directory but the run's own folders.
    expect(
      flags.filter((flag) => flag.startsWith("/data")).every((p) => p.startsWith("/data/runs/4/")),
    ).toBe(true);
  });

  it("leaves the network open only when asked, and then names no port", () => {
    const start = landlockBoundary({ launcher: "/app/sift-boundary" }).wrap("copilot", [], {
      ...runGrants(session),
      openNetwork: true,
    });
    expect(start.args).toContain("--open-network");
    expect(start.args).not.toContain("--connect");
  });

  it("says what holds when the host can set it up", async () => {
    const boundary = landlockBoundary({
      launcher: launcher(["landlock-abi 8", "ok"], 0),
      platform: "linux",
    });
    expect(await boundary.check()).toEqual({
      ok: true,
      detail: "Landlock ABI 8 and a seccomp filter",
    });
  });

  it("says what the host lacks when it cannot", async () => {
    const old = landlockBoundary({
      launcher: launcher(["landlock-abi 4", "the Landlock of this kernel is older than ABI 6"], 1),
      platform: "linux",
    });
    expect(await old.check()).toEqual({
      ok: false,
      message: expect.stringMatching(
        /^This host cannot set up the boundary around a run: the Landlock of this kernel is older than ABI 6\. Sift needs a Linux kernel of 6\.12 or newer/,
      ),
    });
    // A launcher that says ok without a version is not believed.
    const silent = landlockBoundary({ launcher: launcher([], 0), platform: "linux" });
    expect((await silent.check()).ok).toBe(false);

    const unbuilt = landlockBoundary({ launcher: join(dir, "missing"), platform: "linux" });
    expect(await unbuilt.check()).toEqual({
      ok: false,
      message: expect.stringMatching(/is not built/),
    });
    const mac = landlockBoundary({
      launcher: launcher(["landlock-abi 8", "ok"], 0),
      platform: "darwin",
    });
    expect(await mac.check()).toEqual({
      ok: false,
      message: expect.stringMatching(
        /a feature of the Linux kernel \(Landlock\), and this is macOS/,
      ),
    });
  });
});

describe("a round of the Claude Code provider", () => {
  it("starts what the boundary returns, with the run's home as the tool's home", async () => {
    const seen: { command: string; grants: BoundaryGrants }[] = [];
    // In place of the launcher: a program that reports its environment as the round's result.
    const boundary: Boundary = {
      name: "landlock",
      check: () => Promise.resolve({ ok: true, detail: null }),
      wrap: (command, _args, grants) => {
        seen.push({ command, grants });
        return {
          command: process.execPath,
          args: [
            "-e",
            `console.log(JSON.stringify({ type: "result", is_error: false, session_id: "s", result: [process.env.HOME, process.env.TMPDIR, process.env.CLAUDE_CONFIG_DIR].join(" ") }))`,
          ],
        };
      },
    };
    const provider = claudeProvider({ command: "claude-that-is-not-installed", boundary });
    expect(provider.boundary).toBe(boundary);
    const home = { dir: join(dir, "home"), tmp: join(dir, "tmp") };
    const round = await provider
      .session({
        cwd: dir,
        readDirs: [join(dir, "input")],
        writeFile: join(dir, "out", "sift-triage.json"),
        commands: [],
        model: "m",
        logDir: join(dir, "log"),
        home,
      })
      .send("prompt");
    expect(round.failure).toBeNull();
    expect(round.text).toBe(`${home.dir} ${home.tmp} ${join(home.dir, ".claude")}`);
    expect(seen).toEqual([
      {
        command: "claude-that-is-not-installed",
        grants: {
          read: [dir, join(dir, "input")],
          write: [join(dir, "out"), home.dir, home.tmp],
          connect: [],
        },
      },
    ]);
  });
});
