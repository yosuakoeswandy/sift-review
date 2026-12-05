// Opens a throwaway draft pull request in a sandbox repository, so Sift can be
// tried end to end on a real GitHub pull request: inbox sync, the PR page,
// a triage run, comments and reviews.
//
//   pnpm dummy-pr                 open a new one and print its links
//   pnpm dummy-pr --dry-run       make the change in a local clone, push nothing
//   pnpm dummy-pr --close         close every open one and delete its branch
//   pnpm dummy-pr --repo o/name   use another repository
//
// The sandbox is <your GitHub login>/sift-sandbox unless --repo or
// SIFT_SANDBOX_REPO names another. It must already exist and hold a copy of
// Sift's source: the change adds files to packages/diff and appends to its
// index.ts. The change is made in a temporary shallow clone, so no checkout of
// yours is touched. Uses `git` and `gh` with whatever login they already have.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const BRANCH_PREFIX = "sift-dummy/";
const TITLE = "[dummy] Add diffStats to summarise a parsed diff";

function run(cmd: string, args: string[], cwd?: string): string {
  return execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

function sandboxRepo(args: string[]): string {
  const i = args.indexOf("--repo");
  if (i >= 0) {
    const repo = args[i + 1];
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("--repo needs owner/name");
    return repo;
  }
  if (process.env.SIFT_SANDBOX_REPO) return process.env.SIFT_SANDBOX_REPO;
  return `${run("gh", ["api", "user", "--jq", ".login"])}/sift-sandbox`;
}

function timestamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

function open(repo: string, dryRun: boolean): void {
  const branch = `${BRANCH_PREFIX}${timestamp()}`;
  const dir = mkdtempSync(join(tmpdir(), "sift-dummy-"));

  let keep = false;
  try {
    console.log(`Cloning ${repo} …`);
    run("gh", ["repo", "clone", repo, dir, "--", "--quiet", "--depth", "1"]);
    run("git", ["switch", "--quiet", "-c", branch], dir);

    for (const [path, content] of Object.entries(NEW_FILES)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    for (const [path, addition] of Object.entries(APPENDS)) {
      const file = join(dir, path);
      if (!existsSync(file)) throw new Error(`${repo} has no ${path}; is it a copy of Sift?`);
      writeFileSync(file, readFileSync(file, "utf8") + addition);
    }
    run("git", ["add", "--all"], dir);
    run("git", ["commit", "--quiet", "-m", TITLE.replace("[dummy] ", "")], dir);

    if (dryRun) {
      console.log(run("git", ["show", "--stat", "--format=%s", "HEAD"], dir));
      console.log(`\nNothing pushed. The change is in ${dir} on branch ${branch}.`);
      keep = true;
      return;
    }

    console.log(`Pushing ${branch} …`);
    run("git", ["push", "--quiet", "-u", "origin", branch], dir);
  } finally {
    if (!keep) rmSync(dir, { recursive: true, force: true });
  }

  const url = run("gh", [
    "pr",
    "create",
    "--repo",
    repo,
    "--draft",
    "--head",
    branch,
    "--title",
    TITLE,
    "--body",
    PR_BODY,
  ]);
  const number = url.split("/").pop();

  console.log(`\nOpened ${url}`);
  console.log(`In Sift:  http://localhost:7438/${repo}/pull/${number}`);
  console.log(`Triage:   pnpm sift triage ${repo}#${number}`);
  console.log(`Close:    pnpm dummy-pr --close`);
}

function close(repo: string): void {
  const prs = JSON.parse(
    run("gh", [
      "pr",
      "list",
      "--repo",
      repo,
      "--state",
      "open",
      "--limit",
      "200",
      "--json",
      "number,headRefName",
    ]),
  ) as { number: number; headRefName: string }[];
  const dummies = prs.filter((pr) => pr.headRefName.startsWith(BRANCH_PREFIX));
  if (dummies.length === 0) {
    console.log(`No open dummy pull requests in ${repo}.`);
    return;
  }
  for (const pr of dummies) {
    run("gh", ["pr", "close", String(pr.number), "--repo", repo, "--delete-branch"]);
  }
}

const PR_BODY = `A throwaway pull request for trying Sift on a real GitHub pull request. **Do not merge.**

Created by \`pnpm dummy-pr\`; \`pnpm dummy-pr --close\` closes it and deletes its branch.

Adds \`diffStats\` to \`@sift/diff\`: totals of a parsed diff by file status, with tests.
`;

// The change: a small, self-contained feature with a few choices a reviewer
// might want to confirm (binary files count as zero lines, renames count as
// one file, the busiest file wins ties by path).
const NEW_FILES: Record<string, string> = {
  "packages/diff/src/stats.ts": `import type { DiffFile, DiffFileStatus, ParsedDiff } from "./model.ts";

export interface DiffStats {
  files: number;
  additions: number;
  deletions: number;
  /** Number of files per status; statuses with no files are left out. */
  byStatus: Partial<Record<DiffFileStatus, number>>;
  binaryFiles: number;
  /** The file with the most changed lines; ties go to the first path in sort order. */
  busiest: { path: string; changed: number } | null;
}

/** Totals of a parsed diff. A binary file counts as a file with no changed lines. */
export function diffStats(diff: ParsedDiff): DiffStats {
  const stats: DiffStats = {
    files: 0,
    additions: 0,
    deletions: 0,
    byStatus: {},
    binaryFiles: 0,
    busiest: null,
  };
  for (const file of diff.files) {
    stats.files += 1;
    stats.byStatus[file.status] = (stats.byStatus[file.status] ?? 0) + 1;
    if (file.binary) {
      stats.binaryFiles += 1;
      continue;
    }
    stats.additions += file.additions;
    stats.deletions += file.deletions;
    stats.busiest = busier(stats.busiest, file);
  }
  return stats;
}

function busier(current: DiffStats["busiest"], file: DiffFile): DiffStats["busiest"] {
  const changed = file.additions + file.deletions;
  if (changed === 0) return current;
  if (
    current === null ||
    changed > current.changed ||
    (changed === current.changed && file.path < current.path)
  ) {
    return { path: file.path, changed };
  }
  return current;
}
`,
  "packages/diff/test/stats.test.ts": `import { describe, expect, it } from "vitest";
import { diffStats, parseDiff } from "../src/index.ts";

const TWO_FILES = [
  "diff --git a/a.txt b/a.txt",
  "index 1111111..2222222 100644",
  "--- a/a.txt",
  "+++ b/a.txt",
  "@@ -1,2 +1,3 @@",
  " one",
  "-two",
  "+zwei",
  "+drei",
  "diff --git a/b.txt b/b.txt",
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  "+++ b/b.txt",
  "@@ -0,0 +1 @@",
  "+hello",
  "diff --git a/logo.png b/logo.png",
  "new file mode 100644",
  "index 0000000..4444444",
  "Binary files /dev/null and b/logo.png differ",
  "",
].join("\\n");

describe("diffStats", () => {
  it("adds up lines and files", () => {
    const stats = diffStats(parseDiff(TWO_FILES));
    expect(stats).toMatchObject({ files: 3, additions: 3, deletions: 1, binaryFiles: 1 });
    expect(stats.byStatus).toEqual({ modified: 1, added: 2 });
  });

  it("names the busiest file", () => {
    expect(diffStats(parseDiff(TWO_FILES)).busiest).toEqual({ path: "a.txt", changed: 3 });
  });

  it("is empty for an empty diff", () => {
    expect(diffStats(parseDiff(""))).toEqual({
      files: 0,
      additions: 0,
      deletions: 0,
      byStatus: {},
      binaryFiles: 0,
      busiest: null,
    });
  });
});
`,
};

const APPENDS: Record<string, string> = {
  "packages/diff/src/index.ts": `export { diffStats, type DiffStats } from "./stats.ts";\n`,
};

const args = process.argv.slice(2);
try {
  if (args.includes("--help") || args.includes("-h")) {
    console.log("pnpm dummy-pr                open a throwaway draft pull request in the sandbox");
    console.log("pnpm dummy-pr --dry-run      make the change in a local clone, push nothing");
    console.log("pnpm dummy-pr --close        close every open one and delete its branch");
    console.log("pnpm dummy-pr --repo o/name  use another repository (or set SIFT_SANDBOX_REPO)");
  } else if (args.includes("--close")) {
    close(sandboxRepo(args));
  } else {
    open(sandboxRepo(args), args.includes("--dry-run"));
  }
} catch (error) {
  // The failing command has already printed its own error.
  console.error(`dummy-pr: ${(error as Error).message.split("\n")[0]}`);
  process.exitCode = 1;
}
