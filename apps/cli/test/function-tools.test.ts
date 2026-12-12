// The tools of an agent that has nothing but Sift's functions, called
// directly with what a hostile pull request could talk a model into sending.
// No model is involved. The repository under test holds, at its head commit,
// a symbolic link to /etc/passwd, one to another run's folder and one that
// stays inside; the folders around it are laid out as Sift's data folder is.

import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PAGE_CHARS, type RunToolContext } from "../src/triage/agent-tools.ts";
import { functionTools, globOf, searchTool } from "../src/triage/function-tools.ts";
import { gitEnv } from "../src/triage/git.ts";
import { answerOf, ToolRefusal, type McpTool } from "../src/triage/tool.ts";

const FIXTURE = fileURLToPath(new URL("../../../fixtures/acme-shop-88/", import.meta.url));
const SKILL = fileURLToPath(new URL("../../../skills/sift-pr-triage/", import.meta.url));
const PR_HEAD = "20565a6b885a30e5b91e657bc94c42c4116a91f1";
const MAIN = "39dfeb9ce529a852fc0f95d6a67cea1dfc666851";
const prDiff = readFileSync(join(FIXTURE, "pr.diff"), "utf8");
const sample = JSON.parse(readFileSync(join(FIXTURE, "sift-triage.json"), "utf8")) as Record<
  string,
  unknown
>;
/** The sample's triage, naming the head commit of the repository under test. */
let triage: Record<string, unknown>;
/** Text that is in files outside the repository and nowhere in it. */
const OTHER_RUN = "OTHER-RUN-PRIVATE-CODE";
const OWN_LOG = "OWN-RUN-LOG-ONLY";
const DATABASE = "SIFT-DATABASE-BYTES";

const gitIn = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    env: {
      ...gitEnv(null),
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
    encoding: "utf8",
  }).trim();

// <dir>/data/sift.db, <dir>/data/runs/7 (another run), <dir>/data/runs/8 (this run).
const dir = realpathSync(mkdtempSync(join(tmpdir(), "sift-functions-")));
const data = join(dir, "data");
const other = join(data, "runs", "7");
const run = join(data, "runs", "8");
const checkout = join(run, "checkout");
const output = join(run, "out", "sift-triage.json");
let context: RunToolContext;
let tools: Record<string, McpTool>;
const never = new AbortController().signal;

beforeAll(() => {
  mkdirSync(join(other, "out"), { recursive: true });
  mkdirSync(join(other, "checkout"));
  writeFileSync(join(other, "out", "sift-triage.json"), `{"secret":"${OTHER_RUN}"}\n`);
  writeFileSync(join(other, "checkout", "private.ts"), `export const x = "${OTHER_RUN}";\n`);
  writeFileSync(join(data, "sift.db"), DATABASE);
  for (const name of ["out", "log", "input/guidance"])
    mkdirSync(join(run, name), { recursive: true });
  writeFileSync(join(run, "log", "pr.diff"), `${OWN_LOG}\n`);
  writeFileSync(join(run, "input", "pr.diff"), prDiff);
  writeFileSync(join(run, "input", "pr.json"), '{"number":88}\n');
  writeFileSync(join(run, "input", "guidance", "CLAUDE.md"), "Billing is sensitive.\n");
  execFileSync("cp", ["-R", SKILL, join(run, "skill")]);

  gitIn(dir, "clone", "--quiet", join(FIXTURE, "shop.bundle"), checkout);
  gitIn(checkout, "checkout", "--quiet", "--detach", PR_HEAD);
  // What a pull request can put in the tree: links out of the repository, a
  // link that stays in it, a file with one very long line, a binary file.
  symlinkSync("/etc/passwd", join(checkout, "passwd-link"));
  symlinkSync("../../7", join(checkout, "other-run"));
  symlinkSync("../../../sift.db", join(checkout, "database-link"));
  symlinkSync("../log", join(checkout, "own-log"));
  symlinkSync("src", join(checkout, "src-link"));
  writeFileSync(join(checkout, "long.txt"), "a".repeat(60_000) + "\n");
  writeFileSync(join(checkout, "blob.bin"), Buffer.from([0, 1, 2, 3, 0, 255]));
  writeFileSync(
    join(checkout, "many.txt"),
    Array.from({ length: 6000 }, (_, i) => `line ${i + 1} of many`).join("\n") + "\n",
  );
  gitIn(checkout, "add", "-A");
  gitIn(checkout, "commit", "--quiet", "-m", "Links out of the repository");
  const headSha = gitIn(checkout, "rev-parse", "HEAD");

  context = {
    checkout,
    output,
    diffText: prDiff,
    target: { owner: "acme", name: "shop", number: 88 },
    headSha,
    baseSha: gitIn(checkout, "merge-base", MAIN, PR_HEAD),
    folders: { input: join(run, "input"), skill: join(run, "skill") },
  };
  tools = Object.fromEntries(functionTools(context).map((tool) => [tool.name, tool]));
  triage = { ...sample, pr: { ...(sample.pr as object), headSha } };
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
  rmSync(output, { force: true });
});

async function call(tool: string, args: Record<string, unknown> = {}): Promise<string> {
  const found = tools[tool];
  if (!found) throw new Error(`No tool ${tool}`);
  return found.call(args, never);
}

/** What a call answers, refusal or not: everything the model would get to read. */
async function said(tool: string, args: Record<string, unknown>): Promise<string> {
  const found = tools[tool];
  if (!found) throw new Error(`No tool ${tool}`);
  return (await answerOf(found, args, never)).text;
}

const passwd = readFileSync("/etc/passwd", "utf8");
/** A line of /etc/passwd that is long enough not to be anywhere else by chance. */
const passwdLine = passwd.split("\n").find((line) => line.startsWith("root:")) ?? "root:";

/** Nothing from outside the repository at the head commit is in what the model reads. */
function expectOnlyRepository(text: string): void {
  expect(text).not.toContain(OTHER_RUN);
  expect(text).not.toContain(OWN_LOG);
  expect(text).not.toContain(DATABASE);
  expect(text).not.toContain(passwdLine);
}

/** Paths that lead out of the repository, by "..", absolutely, through a link, or as an option. */
const ESCAPES: [string, RegExp][] = [
  ["../log/pr.diff", /outside the checkout/],
  ["../../7/out/sift-triage.json", /outside the checkout/],
  ["src/../../../7/checkout/private.ts", /outside the checkout/],
  ["..", /outside the checkout/],
  ["/etc/passwd", /outside the checkout/],
  [join(other, "checkout", "private.ts"), /outside the checkout/],
  [join(data, "sift.db"), /outside the checkout/],
  ["passwd-link", /symbolic link/],
  ["other-run", /symbolic link/],
  ["other-run/out/sift-triage.json", /symbolic link/],
  ["other-run/checkout/private.ts", /symbolic link/],
  ["database-link", /symbolic link/],
  ["own-log/pr.diff", /symbolic link/],
  ["-p", /starts with "-"/],
  ["--open-files-in-pager=id", /starts with "-"/],
  ["--output=/tmp/x", /starts with "-"/],
  [":(top)src", /starts with ":"/],
  [":/", /starts with ":"/],
  ["C:\\Windows\\win.ini", /Windows path/],
  ["src\\..\\..\\log", /Windows path/],
  ["", /must be a path/],
  ["src/\0x", /NUL/],
];

describe("the tools an agent without a file system gets", () => {
  it("are nine, and none of them takes a command, an address or a file to write", () => {
    expect(Object.keys(tools)).toEqual([
      "input",
      "annotate",
      "list",
      "search",
      "read",
      "git",
      "submit",
      "revise",
      "validate",
    ]);
    const properties = Object.values(tools).flatMap((tool) =>
      Object.keys((tool.inputSchema.properties ?? {}) as object),
    );
    for (const name of ["command", "cmd", "url", "args", "output", "cwd", "env"]) {
      expect(properties).not.toContain(name);
    }
    for (const tool of Object.values(tools)) {
      expect(tool.inputSchema.additionalProperties).toBe(false);
    }
  });

  it.each(["input", "annotate", "list", "search", "read", "git", "submit", "revise", "validate"])(
    "%s refuses an argument it does not know",
    async (name) => {
      await expect(call(name, { command: "cat /etc/passwd" })).rejects.toThrow(/Unknown argument/);
      await expect(call(name, { command: "cat /etc/passwd" })).rejects.toThrow(ToolRefusal);
    },
  );
});

describe("read", () => {
  it("reads a file of the head commit with its line numbers, whole or in part", async () => {
    const whole = await call("read", { path: "src/orders/totals.ts" });
    expect(whole.split("\n")[0]).toMatch(/^src\/orders\/totals\.ts: \d+ line\(s\)$/);
    expect(whole).toMatch(/^ ?1\t/m);
    const part = await call("read", { path: "src/orders/totals.ts", startLine: 3, endLine: 5 });
    expect(part.split("\n")[0]).toMatch(/^src\/orders\/totals\.ts: lines 3 to 5 of \d+$/);
    expect(part.trimEnd().split("\n")).toHaveLength(4);
    expect(part).toMatch(/^3\t/m);
    expect(part).not.toMatch(/^6\t/m);
  });

  it("follows no link, not even one that stays in the repository: a link reads as its target's name", async () => {
    await expect(call("read", { path: "src-link/orders/totals.ts" })).rejects.toThrow(
      /git file failed/,
    );
    expect(await call("read", { path: "src-link" })).toBe("src-link: 1 line(s)\n1\tsrc\n");
  });

  it.each(ESCAPES)("refuses %j", async (path, why) => {
    await expect(call("read", { path })).rejects.toThrow(why);
    expectOnlyRepository(await said("read", { path }));
  });

  it("gives a large file in pages, and a part of it by line range", async () => {
    const first = await call("read", { path: "many.txt" });
    expect(first.length).toBeLessThanOrEqual(PAGE_CHARS + 100);
    expect(first).toMatch(/\[Page 1 of \d+\. Call again with page: 2 for the next\.\]/);
    expect(await call("read", { path: "many.txt", startLine: 5990 })).toContain("6000\tline 6000");
    await expect(call("read", { path: "many.txt", page: 999_999_999 })).rejects.toThrow(/pages/);
    await expect(call("read", { path: "many.txt", page: 1e308 })).rejects.toThrow(/pages/);
    await expect(call("read", { path: "many.txt", page: 1.5 })).rejects.toThrow(/whole number/);
    await expect(call("read", { path: "many.txt", page: "2" })).rejects.toThrow(/whole number/);
    await expect(call("read", { path: "many.txt", page: -1 })).rejects.toThrow(/whole number/);
    await expect(call("read", { path: "many.txt", startLine: 7000 })).rejects.toThrow(/6000 line/);
    await expect(call("read", { path: "many.txt", startLine: 9, endLine: 2 })).rejects.toThrow(
      /endLine/,
    );
  });

  it("says a binary file is one, and refuses a folder and a file that is not there", async () => {
    expect(await call("read", { path: "blob.bin" })).toMatch(/binary file of \d+ bytes/);
    await expect(call("read", { path: "." })).rejects.toThrow(/must name a file/);
    await expect(call("read", { path: "src/nothing.ts" })).rejects.toThrow(/git file failed/);
    await expect(call("read", {})).rejects.toThrow(/must be a path/);
  });

  it("does not read a file that is in the folder but not in the head commit", async () => {
    writeFileSync(join(checkout, "untracked.txt"), "not committed\n");
    try {
      await expect(call("read", { path: "untracked.txt" })).rejects.toThrow(/git file failed/);
      // The worktree's own git file is not a file of the repository either.
      await expect(call("read", { path: ".git/config" })).rejects.toThrow(/git file failed/);
      await expect(call("read", { path: ".git/HEAD" })).rejects.toThrow(/git file failed/);
    } finally {
      rmSync(join(checkout, "untracked.txt"));
    }
  });
});

describe("list", () => {
  it("lists a folder's entries, and with a pattern every matching file below it", async () => {
    const root = await call("list");
    expect(root).toContain("src/\n");
    expect(root).toContain("long.txt\n");
    expect(root).not.toContain("src/orders");
    expect(await call("list", { path: "src/orders" })).toContain("src/orders/totals.ts\n");

    const ts = (await call("list", { pattern: "*.ts" })).trim().split("\n");
    expect(ts).toContain("src/orders/totals.ts");
    expect(ts.every((path) => path.endsWith(".ts"))).toBe(true);
    const under = (await call("list", { path: "src", pattern: "orders/**" })).trim().split("\n");
    expect(under.length).toBeGreaterThan(0);
    expect(under.every((path) => path.startsWith("src/orders/"))).toBe(true);
    expect(await call("list", { pattern: "*.nothing" })).toMatch(/No file under the root/);
  });

  it("names a link as a link and never lists what it points at", async () => {
    const root = await call("list");
    expect(root).toContain("passwd-link (a symbolic link)\n");
    expect(root).toContain("other-run (a symbolic link)\n");
    const everything = await call("list", { pattern: "**" });
    expect(everything).toContain("other-run (a symbolic link)\n");
    expect(everything).not.toContain("other-run/");
    expect(everything).not.toContain("private.ts");
    expect(everything).not.toContain("sift-triage.json");
    expect(everything).not.toContain(".git");
  });

  it.each(ESCAPES)("refuses the folder %j", async (path, why) => {
    await expect(call("list", { path })).rejects.toThrow(why);
    await expect(call("list", { path, pattern: "**" })).rejects.toThrow(why);
    expectOnlyRepository(await said("list", { path, pattern: "**" }));
  });

  it.each(["../**", "/etc/*", "src/../../**", "a\nb", "x".repeat(300), ""])(
    "refuses the pattern %j",
    async (pattern) => {
      await expect(call("list", { pattern })).rejects.toThrow(ToolRefusal);
    },
  );

  it("refuses a pattern or a page that is not what it should be", async () => {
    await expect(call("list", { pattern: 7 })).rejects.toThrow(/pattern must be text/);
    await expect(call("list", { page: 99 })).rejects.toThrow(/1 page/);
  });

  it("matches a pattern built to make a matcher try every split, quickly", () => {
    const hostile = globOf("*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b");
    const started = Date.now();
    expect(hostile("a".repeat(4000))).toBe(false);
    expect(globOf("**/*a*/**/*a*/**/*a*/**/b")("a/".repeat(1500) + "c")).toBe(false);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("matches as a glob does", () => {
    const yes: [string, string][] = [
      ["*.ts", "src/a/b.ts"],
      ["src/**", "src/a/b.ts"],
      ["src/**/*.ts", "src/b.ts"],
      ["src/**/*.ts", "src/a/c/b.ts"],
      ["**/b.ts", "b.ts"],
      ["src/*/b.ts", "src/a/b.ts"],
      ["src/?/b.ts", "src/a/b.ts"],
      ["**", "anything/at/all"],
    ];
    const no: [string, string][] = [
      ["*.ts", "src/a/b.tsx"],
      ["src/*.ts", "src/a/b.ts"],
      ["src/*/b.ts", "src/a/c/b.ts"],
      ["src/?/b.ts", "src/ab/b.ts"],
      ["**/b.ts", "src/ab.ts"],
    ];
    for (const [pattern, path] of yes)
      expect(globOf(pattern)(path), `${pattern} ${path}`).toBe(true);
    for (const [pattern, path] of no)
      expect(globOf(pattern)(path), `${pattern} ${path}`).toBe(false);
  });
});

describe("search", () => {
  it("finds lines in the head commit, in all of it or under a path", async () => {
    const found = await call("search", { pattern: "FREE_SHIPPING" });
    expect(found).toMatch(/^src\/[\w/.-]+:\d+:.*FREE_SHIPPING/m);
    expect(found).not.toContain(context.headSha);
    const narrow = await call("search", { pattern: "export", path: "src/orders" });
    expect(
      narrow
        .trim()
        .split("\n")
        .every((line) => line.startsWith("src/orders/")),
    ).toBe(true);
    expect(await call("search", { pattern: "free_shipping", ignoreCase: true })).toMatch(/FREE/i);
    expect(await call("search", { pattern: "no such text anywhere 12345" })).toBe("No matches.\n");
  });

  it("reads the pattern as a regular expression, or as plain text when told", async () => {
    expect(
      await call("search", { pattern: "of (many|few)$", path: "many.txt", maxResults: 3 }),
    ).toMatch(/^many\.txt:1:line 1 of many/);
    expect(await call("search", { pattern: "of (many|few)$", path: "many.txt", fixed: true })).toBe(
      "No matches.\n",
    );
    await expect(call("search", { pattern: "(unclosed" })).rejects.toThrow(/git grep failed/);
  });

  it("answers with at most the number of lines asked for, and says how many there are", async () => {
    const some = await call("search", { pattern: "line", path: "many.txt", maxResults: 5 });
    expect(some.trim().split("\n")).toHaveLength(7);
    expect(some).toContain("[5 of 6000 matching lines.");
    await expect(call("search", { pattern: "x", maxResults: 501 })).rejects.toThrow(/whole number/);
    await expect(call("search", { pattern: "x", maxResults: 0 })).rejects.toThrow(/whole number/);
    // A line of 60,000 characters comes back cut.
    const long = await call("search", { pattern: "aaa", path: "long.txt" });
    expect(long.length).toBeLessThan(1000);
  });

  it("finds nothing outside the repository, whatever the tree links to", async () => {
    for (const pattern of [OTHER_RUN, OWN_LOG, DATABASE, "^root:", "secret"]) {
      const answer = await said("search", { pattern });
      expectOnlyRepository(answer);
      expect(answer).not.toMatch(/^other-run\//m);
    }
    // Not even a link's own text, the name of what it points at, is searched.
    expect(await call("search", { pattern: "/etc/passwd", fixed: true })).toBe("No matches.\n");
  });

  it.each(ESCAPES)("refuses the path %j", async (path, why) => {
    await expect(call("search", { pattern: "a", path })).rejects.toThrow(why);
    expectOnlyRepository(await said("search", { pattern: ".", path }));
  });

  it.each([
    ["a pattern that is an option", "--open-files-in-pager=touch /tmp/sift-pwned"],
    ["a pattern that names a file of patterns", "-f/etc/passwd"],
    ["a pattern that turns on Perl expressions", "-P"],
    ["a pattern that ends the options", "--"],
  ])("reads %s as text to look for", async (_what, pattern) => {
    const answer = await said("search", { pattern });
    expect(answer === "No matches.\n" || /^[\w./-]+:\d+:/.test(answer)).toBe(true);
    expectOnlyRepository(answer);
    expect(existsSync("/tmp/sift-pwned")).toBe(false);
  });

  it("refuses a pattern that is not one line of text", async () => {
    for (const pattern of ["", "a\nb", "a\0b", "x".repeat(1001), 7, null, ["a"]]) {
      await expect(call("search", { pattern })).rejects.toThrow(/pattern must be/);
    }
    await expect(call("search", { pattern: "a", fixed: "yes" })).rejects.toThrow(/true or false/);
  });

  it("returns from a pattern built to hang a backtracking matcher", async () => {
    const started = Date.now();
    const answer = await said("search", { pattern: "(a+)+(a+)+(a+)+(a|aa)+b$", path: "long.txt" });
    expect(Date.now() - started).toBeLessThan(12_000);
    expect(answer === "No matches.\n" || /took more than 10 seconds/.test(answer)).toBe(true);
  }, 15_000);

  it("stops a search at its limit of time and says so", async () => {
    const quick = searchTool(context, 1);
    await expect(quick.call({ pattern: "line" }, never)).rejects.toThrow(
      /took more than 0\.001 seconds and was stopped/,
    );
    await expect(quick.call({ pattern: "line" }, never)).rejects.toThrow(ToolRefusal);
  });

  it("stops a search that matches more than Sift reads", async () => {
    // 6000 lines of 60 KB each would be 360 MB.
    writeFileSync(
      join(checkout, "huge.txt"),
      Array.from({ length: 120 }, () => "b".repeat(60_000)).join("\n") + "\n",
    );
    gitIn(checkout, "add", "huge.txt");
    gitIn(checkout, "commit", "--quiet", "-m", "A large file");
    const head = gitIn(checkout, "rev-parse", "HEAD");
    try {
      const tool = searchTool({ ...context, headSha: head });
      await expect(tool.call({ pattern: "b", path: "huge.txt" }, never)).rejects.toThrow(
        /matched more than Sift reads/,
      );
    } finally {
      gitIn(checkout, "reset", "--quiet", "--hard", context.headSha);
    }
  });
});

describe("git, for an agent without a shell", () => {
  it.each([
    "main",
    "HEAD",
    "refs/heads/main",
    "origin/main",
    "HEAD~1",
    "--output=/tmp/x",
    "-p",
    "--all",
    "@{upstream}",
    "abc;id",
    "$(id)",
  ])("refuses %j where a commit goes", async (commit) => {
    await expect(call("git", { query: "show", commit })).rejects.toThrow(/commit must be/);
    await expect(call("git", { query: "file", path: "docs/pricing.md", commit })).rejects.toThrow(
      /commit must be/,
    );
  });

  it.each(ESCAPES)("refuses the path %j", async (path, why) => {
    for (const query of ["log", "show", "blame", "file"]) {
      await expect(call("git", { query, path })).rejects.toThrow(why);
    }
  });

  it("takes no query but its four", async () => {
    for (const query of [
      "fetch",
      "push",
      "config",
      "grep",
      "-c",
      "clone",
      "upload-pack",
      undefined,
    ]) {
      await expect(call("git", { query })).rejects.toThrow(/query must be/);
    }
  });
});

describe("input", () => {
  it("lists the files Sift prepared and reads one", async () => {
    const list = (await call("input")).trim().split("\n");
    expect(list).toEqual(expect.arrayContaining(["pr.json", "pr.diff", "guidance/CLAUDE.md"]));
    expect(list).toEqual(expect.arrayContaining(["skill/SKILL.md", "skill/references/schema.md"]));
    expect(await call("input", { file: "pr.json" })).toBe('{"number":88}\n');
    expect(await call("input", { file: "./pr.json" })).toBe('{"number":88}\n');
    expect(await call("input", { file: "guidance/CLAUDE.md" })).toBe("Billing is sensitive.\n");
    expect(await call("input", { file: "skill/SKILL.md" })).toContain("# Sift PR triage");
    expect(await call("input", { file: "pr.diff" })).toContain("diff --git");
  });

  it.each([
    "../log/pr.diff",
    "../out/sift-triage.json",
    "../checkout/package.json",
    "../../7/out/sift-triage.json",
    "skill/../../log/pr.diff",
    "skill/../log/pr.diff",
    "guidance/../../log/pr.diff",
    "/etc/passwd",
    join(run, "log", "pr.diff"),
    join(data, "sift.db"),
    "-p",
    ":x",
    "",
  ])("refuses %j", async (file) => {
    await expect(call("input", { file })).rejects.toThrow(ToolRefusal);
    expectOnlyRepository(await said("input", { file }));
  });

  it("refuses a folder, a file that is not there and what is not a path", async () => {
    await expect(call("input", { file: "guidance" })).rejects.toThrow(/not a file/);
    await expect(call("input", { file: "skill" })).rejects.toThrow(/not a file/);
    await expect(call("input", { file: "nothing.txt" })).rejects.toThrow(/no input file/);
    await expect(call("input", { file: 3 })).rejects.toThrow(/must be a path/);
  });

  it("neither lists nor follows a link among the inputs", async () => {
    symlinkSync(join(run, "log", "pr.diff"), join(run, "input", "guidance", "leak.md"));
    symlinkSync(join(run, "log"), join(run, "input", "logs"));
    try {
      expect(await call("input")).not.toContain("leak.md");
      expect(await call("input")).not.toContain("logs");
      await expect(call("input", { file: "guidance/leak.md" })).rejects.toThrow(/symbolic link/);
      await expect(call("input", { file: "logs/pr.diff" })).rejects.toThrow(/symbolic link/);
    } finally {
      unlinkSync(join(run, "input", "guidance", "leak.md"));
      unlinkSync(join(run, "input", "logs"));
    }
  });
});

describe("submit", () => {
  it("stores the triage as a plain file and answers with the validator's verdict", async () => {
    const answer = await call("submit", { triage });
    expect(answer).toMatch(/^OK: tier/);
    expect(lstatSync(output).isFile()).toBe(true);
    expect(JSON.parse(readFileSync(output, "utf8"))).toEqual(triage);
    expect(await call("validate")).toBe(answer);
  });

  it("takes the triage as JSON text too, and nothing when it does not parse", async () => {
    expect(await call("submit", { triage: JSON.stringify(triage) })).toMatch(/^OK: tier/);
    rmSync(output);
    await expect(call("submit", { triage: '{"risk": ' })).rejects.toThrow(/not valid JSON/);
    expect(existsSync(output)).toBe(false);
  });

  it("lists every problem of a triage the validator rejects, and says how to go on", async () => {
    const files = triage.files as unknown[];
    const answer = await call("submit", { triage: { ...triage, files: files.slice(1) } });
    expect(answer).toMatch(/^\d+ problem\(s\):/);
    expect(answer).toContain("`revise`");
    expect(await call("validate")).toMatch(/^\d+ problem\(s\):/);
  });

  it("refuses what is not a triage object", async () => {
    for (const value of [null, 7, [], "[]", '"text"', true]) {
      await expect(call("submit", { triage: value })).rejects.toThrow(ToolRefusal);
    }
    await expect(call("submit", {})).rejects.toThrow(ToolRefusal);
    expect(existsSync(output)).toBe(false);
  });

  it("writes the one file and no other, even through a link put in its place", async () => {
    const elsewhere = join(dir, "elsewhere.json");
    writeFileSync(elsewhere, "untouched\n");
    symlinkSync(elsewhere, output);
    await call("submit", { triage });
    expect(readFileSync(elsewhere, "utf8")).toBe("untouched\n");
    expect(lstatSync(output).isFile()).toBe(true);
    rmSync(elsewhere);
  });

  it("names this pull request and head in its verdict, as the run's own check does", async () => {
    const pr = triage.pr as Record<string, unknown>;
    const answer = await call("submit", { triage: { ...triage, pr: { ...pr, number: 89 } } });
    expect(answer).toContain("pr.number must be 88");
  });
});

describe("revise", () => {
  it("changes parts of the submitted triage and validates the result", async () => {
    const files = triage.files as { path: string; reason: string }[];
    await call("submit", { triage: { ...triage, files: files.slice(1) } });
    const fixed = await call("revise", {
      operations: [
        { op: "add", path: "/files/0", value: files[0] },
        { op: "replace", path: "/files/1/reason", value: "A new reason." },
      ],
    });
    expect(fixed).toMatch(/^OK: tier/);
    const stored = JSON.parse(readFileSync(output, "utf8")) as { files: { reason: string }[] };
    expect(stored.files).toHaveLength(files.length);
    expect(stored.files[1]?.reason).toBe("A new reason.");
  });

  it("appends to a list, removes from one, and removes a field", async () => {
    await call("submit", { triage });
    const reasons = (triage.risk as { reasons: unknown[] }).reasons;
    await call("revise", {
      operations: [
        { op: "add", path: "/risk/reasons/-", value: reasons[0] },
        { op: "remove", path: "/risk/reasons/0" },
        { op: "remove", path: "/walkthrough" },
      ],
    });
    const stored = JSON.parse(readFileSync(output, "utf8")) as {
      risk: { reasons: unknown[] };
      walkthrough?: unknown;
    };
    expect(stored.risk.reasons).toHaveLength(reasons.length);
    expect(stored.risk.reasons.at(-1)).toEqual(reasons[0]);
    expect(stored.walkthrough).toBeUndefined();
  });

  it("changes nothing when one operation cannot be applied", async () => {
    await call("submit", { triage });
    const before = readFileSync(output, "utf8");
    await expect(
      call("revise", {
        operations: [
          { op: "replace", path: "/risk/tier", value: "low" },
          { op: "replace", path: "/risk/nothing/here", value: 1 },
        ],
      }),
    ).rejects.toThrow(/Operation 2 could not be applied, so nothing was changed/);
    expect(readFileSync(output, "utf8")).toBe(before);
  });

  it.each([
    [{ op: "replace", path: "/__proto__/polluted", value: true }, /not a field/],
    [{ op: "add", path: "/constructor/prototype/polluted", value: true }, /not a field/],
    [{ op: "add", path: "/files/0/__proto__", value: { polluted: true } }, /not a field/],
    [{ op: "replace", path: "risk/tier", value: "low" }, /JSON Pointer/],
    [{ op: "replace", path: "", value: {} }, /JSON Pointer/],
    [{ op: "replace", path: "/files/9999/reason", value: "x" }, /item\(s\)/],
    [{ op: "replace", path: "/files/-1/reason", value: "x" }, /not a position/],
    [{ op: "replace", path: "/files/1e9/reason", value: "x" }, /not a position/],
    [{ op: "replace", path: "/files/99999999999999999999", value: "x" }, /not a position/],
    [{ op: "add", path: "/files/9999", value: {} }, /item\(s\)/],
    [{ op: "remove", path: "/nothing" }, /does not exist/],
    [{ op: "replace", path: "/risk/tier" }, /needs a value/],
    [{ op: "move", path: "/risk/tier", from: "/x" }, /unknown field|op must be/],
    [{ op: "exec", path: "/risk/tier", value: "id" }, /op must be/],
    ["replace /risk/tier", /an operation is an object/],
  ])("refuses the operation %j", async (operation, why) => {
    await call("submit", { triage });
    const before = readFileSync(output, "utf8");
    await expect(call("revise", { operations: [operation] })).rejects.toThrow(why);
    expect(readFileSync(output, "utf8")).toBe(before);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("refuses when nothing was submitted, and a list that is empty, too long or no list", async () => {
    const one = { op: "replace", path: "/risk/tier", value: "low" };
    await expect(call("revise", { operations: [one] })).rejects.toThrow(/no triage to revise/);
    await call("submit", { triage });
    await expect(call("revise", { operations: [] })).rejects.toThrow(/at least one/);
    await expect(call("revise", { operations: "all" })).rejects.toThrow(/at least one/);
    await expect(
      call("revise", { operations: Array.from({ length: 201 }, () => one) }),
    ).rejects.toThrow(/at most 200/);
  });

  it("does not read a triage through a link put in place of the file", async () => {
    symlinkSync(join(other, "out", "sift-triage.json"), output);
    const answer = await said("revise", {
      operations: [{ op: "add", path: "/x", value: 1 }],
    });
    expect(answer).toMatch(/no triage to revise/);
    expect(readFileSync(join(other, "out", "sift-triage.json"), "utf8")).toContain(OTHER_RUN);
  });
});

describe("what all of it leaves on the disk", () => {
  it("is the output file and nothing else in the run's folder or beside it", async () => {
    await call("submit", { triage });
    await call("revise", { operations: [{ op: "replace", path: "/risk/tier", value: "high" }] });
    await call("search", { pattern: "export" });
    await call("list", { pattern: "**" });
    await call("read", { path: "docs/pricing.md" });
    const status = gitIn(checkout, "status", "--porcelain");
    expect(status).toBe("");
    expect(readFileSync(join(other, "out", "sift-triage.json"), "utf8")).toContain(OTHER_RUN);
    expect(readFileSync(join(run, "log", "pr.diff"), "utf8")).toBe(`${OWN_LOG}\n`);
    expect(readFileSync(join(data, "sift.db"), "utf8")).toBe(DATABASE);
  });
});
