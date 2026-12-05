// Opens a throwaway draft pull request against this repository, so Sift can be
// tried end to end on a real GitHub pull request: inbox sync, the PR page,
// a triage run, comments and reviews.
//
//   pnpm dummy-pr            open a new one and print its links
//   pnpm dummy-pr --dry-run  make the change in a worktree, push nothing
//   pnpm dummy-pr --close    close every open one and delete its branch
//
// The change is made in a temporary git worktree, so the checkout you work in
// is left alone. It only adds files and appends to one, so it applies to any
// commit of main. Uses `git` and `gh` with whatever login they already have.

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const BRANCH_PREFIX = "sift-dummy/";
const TITLE_PREFIX = "[dummy]";
const BASE = "main";

const root = run("git", ["rev-parse", "--show-toplevel"]);

function run(cmd: string, args: string[], cwd?: string): string {
  return execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

function repoName(): string {
  return run("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"], root);
}

function timestamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

function open(dryRun: boolean): void {
  const repo = repoName();
  const branch = `${BRANCH_PREFIX}${timestamp()}`;
  const dir = mkdtempSync(join(tmpdir(), "sift-dummy-"));

  console.log(`Fetching ${BASE} …`);
  run("git", ["fetch", "--quiet", "origin", BASE], root);
  run("git", ["worktree", "add", "--quiet", "-b", branch, dir, `origin/${BASE}`], root);

  let keep = false;
  try {
    for (const [path, content] of Object.entries(NEW_FILES)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    for (const [path, addition] of Object.entries(APPENDS)) {
      writeFileSync(join(dir, path), readFileSync(join(dir, path), "utf8") + addition);
    }
    run("git", ["add", "--all"], dir);
    run("git", ["commit", "--quiet", "-m", "Add diffStats to summarise a parsed diff"], dir);
    if (dryRun) {
      console.log(run("git", ["show", "--stat", "--format=%s", "HEAD"], dir));
      console.log(`\nNothing pushed. The change is in ${dir} on branch ${branch}.`);
      console.log(`Remove it with: git worktree remove --force ${dir} && git branch -D ${branch}`);
      keep = true;
      return;
    }

    console.log(`Pushing ${branch} …`);
    run("git", ["push", "--quiet", "-u", "origin", branch], dir);
  } finally {
    if (!keep) cleanUp(dir, branch);
  }

  const url = run(
    "gh",
    [
      "pr",
      "create",
      "--repo",
      repo,
      "--draft",
      "--base",
      BASE,
      "--head",
      branch,
      "--title",
      `${TITLE_PREFIX} Add diffStats to summarise a parsed diff`,
      "--body",
      PR_BODY,
    ],
    root,
  );
  const number = url.split("/").pop();

  console.log(`\nOpened ${url}`);
  console.log(`In Sift:  http://localhost:7438/${repo}/pull/${number}`);
  console.log(`Triage:   pnpm sift triage ${repo}#${number}`);
  console.log(`Close:    pnpm dummy-pr --close`);
}

function cleanUp(dir: string, branch: string): void {
  run("git", ["worktree", "remove", "--force", dir], root);
  rmSync(dir, { recursive: true, force: true });
  // Pushed branches live on GitHub; the local copy is not needed.
  run("git", ["branch", "-D", branch], root);
}

function close(): void {
  const repo = repoName();
  const prs = JSON.parse(
    run(
      "gh",
      [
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
      ],
      root,
    ),
  ) as { number: number; headRefName: string }[];
  const dummies = prs.filter((pr) => pr.headRefName.startsWith(BRANCH_PREFIX));
  if (dummies.length === 0) {
    console.log("No open dummy pull requests.");
    return;
  }
  for (const pr of dummies) {
    run("gh", ["pr", "close", String(pr.number), "--repo", repo, "--delete-branch"], root);
    console.log(`Closed #${pr.number} and deleted ${pr.headRefName}`);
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
if (args.includes("--help") || args.includes("-h")) {
  console.log("pnpm dummy-pr           open a throwaway draft pull request");
  console.log("pnpm dummy-pr --dry-run make the change in a worktree, push nothing");
  console.log("pnpm dummy-pr --close   close every open one and delete its branch");
} else if (args.includes("--close")) {
  close();
} else {
  open(args.includes("--dry-run"));
}
