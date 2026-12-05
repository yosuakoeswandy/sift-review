// Opens a throwaway draft pull request in a sandbox repository, so Sift can be
// tried end to end on a real GitHub pull request: inbox sync, the PR page, a
// triage run, comments and reviews.
//
//   pnpm dummy-pr [feature]       open a pull request for a feature (default settle-up)
//   pnpm dummy-pr --list          list the features
//   pnpm dummy-pr --dry-run       make the commits in a local clone, push nothing
//   pnpm dummy-pr --close         close every open one and delete its branch (--dry-run lists them)
//   pnpm dummy-pr --repo o/name   use another sandbox repository
//
// The sandbox holds Tab, a small made-up app for shared group expenses, and
// defaults to <your GitHub login>/sift-sandbox (SIFT_SANDBOX_REPO or --repo
// name another). Its `base` tag is scripts/dummy-pr/base.patch; each feature
// is a series of commits on top of it, kept as scripts/dummy-pr/<feature>.patch.
// Branching from the tag rather than main keeps every feature applying even
// if something is merged. The work happens in a temporary clone, so no
// checkout of yours is touched. Uses `git` and `gh` with the login they have.
//
// A new sandbox: an empty private repository, then in an empty folder
//   git init -b main && git am <path>/base.patch && git tag base
//   git remote add origin <url> && git push origin main base

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BRANCH_PREFIX = "sift-dummy/";
const PATCHES = join(import.meta.dirname, "dummy-pr");
const NOTE =
  "\n\n---\n_A throwaway pull request for trying Sift, opened by `pnpm dummy-pr`. Do not merge; `pnpm dummy-pr --close` closes it._\n";

interface Feature {
  title: string;
  body: string;
}

// Written the way a person would describe their pull request, because the
// triage agent reads the description.
const FEATURES: Record<string, Feature> = {
  "settle-up": {
    title: "Record payments to settle up",
    body: `Members could see who owes whom, but there was no way to say a debt had been paid, so balances never went back to zero.

This adds payments between members:

- a \`payments\` table (new migration) and \`recordPayment\` in the store
- balances count payments: the payer moves towards zero, the receiver away from it
- \`POST /api/groups/:id/payments\` with validation (both must be members, no paying yourself, positive amount)
- a **Mark paid** button on each suggested transfer, and a Payments list on the group page

A payment records the full suggested amount; partial payments work through the API but have no form yet. Paying more than owed is allowed and makes the payer a creditor (tested).`,
  },
  shares: {
    title: "Split expenses by shares",
    body: `Not every expense is shared evenly: the person with the big room pays more of the rent. This lets each participant take a number of shares (1 to 100) of an expense.

- \`splitByWeights\` in \`money.ts\`: rounds every share down, then gives the leftover cents to the largest remainders, earlier participants first on a tie. \`splitEvenly\` now calls it with equal weights and gives the same results as before.
- \`expense_shares\` gets a \`weight\` column (migration; existing rows are even splits, so the default of 1 is right)
- the API accepts a participant as a member id (one share, as before) or \`{ memberId, weight }\`
- the expense form has a shares field per member; the expense list shows the split when it is uneven

The rounding rule in CLAUDE.md is updated to match.`,
  },
  rename: {
    title: "Rename a group",
    body: "Click the group's name to edit it; Enter saves, Escape cancels. Adds `PATCH /api/groups/:id` with the same name rules as creating a group.",
  },
};
const DEFAULT_FEATURE = "settle-up";

function run(cmd: string, args: string[], cwd?: string): string {
  return execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
  }).trim();
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} needs a value`);
  return value;
}

function sandboxRepo(args: string[]): string {
  const repo = option(args, "--repo") ?? process.env.SIFT_SANDBOX_REPO;
  if (repo !== undefined) {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`${repo} is not owner/name`);
    return repo;
  }
  return `${run("gh", ["api", "user", "--jq", ".login"])}/sift-sandbox`;
}

function timestamp(): string {
  return new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
}

function open(repo: string, name: string, dryRun: boolean): void {
  const feature = FEATURES[name];
  const patch = join(PATCHES, `${name}.patch`);
  if (!feature || !existsSync(patch)) {
    throw new Error(`no feature "${name}"; try one of: ${Object.keys(FEATURES).join(", ")}`);
  }
  const branch = `${BRANCH_PREFIX}${name}-${timestamp()}`;
  const dir = mkdtempSync(join(tmpdir(), "sift-dummy-"));

  let keep = false;
  try {
    console.log(`Cloning ${repo} …`);
    run("gh", [
      "repo",
      "clone",
      repo,
      dir,
      "--",
      "--quiet",
      "--depth",
      "1",
      "--branch",
      "base",
      "-c",
      "advice.detachedHead=false",
    ]);
    run("git", ["switch", "--quiet", "-c", branch], dir);
    run("git", ["am", "--quiet", patch], dir);

    if (dryRun) {
      console.log(run("git", ["log", "--format=%s", "--stat", "base..HEAD"], dir));
      console.log(`\nNothing pushed. The commits are in ${dir} on branch ${branch}.`);
      keep = true;
      return;
    }
    console.log(`Pushing ${branch} …`);
    run("git", ["push", "--quiet", "origin", branch], dir);
  } finally {
    if (!keep) rmSync(dir, { recursive: true, force: true });
  }

  let url: string;
  try {
    url = run("gh", [
      "pr",
      "create",
      "--repo",
      repo,
      "--draft",
      "--base",
      "main",
      "--head",
      branch,
      "--title",
      feature.title,
      "--body",
      feature.body + NOTE,
    ]);
  } catch (error) {
    // --close only finds branches through open pull requests, so a branch
    // left without one would never be cleaned up.
    console.log(`Deleting ${branch} …`);
    run("gh", ["api", "--silent", "-X", "DELETE", `repos/${repo}/git/refs/heads/${branch}`]);
    throw error;
  }
  const number = url.split("/").pop();

  console.log(`\nOpened ${url}`);
  console.log(`In Sift:  http://localhost:7438/${repo}/pull/${number}`);
  console.log(`Triage:   pnpm sift triage ${repo}#${number}`);
  console.log(`Close:    pnpm dummy-pr --close`);
}

function close(repo: string, dryRun: boolean): void {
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
    if (dryRun) {
      console.log(`Would close #${pr.number} (${pr.headRefName})`);
      continue;
    }
    // gh reports the closed pull request and the deleted branch itself.
    run("gh", ["pr", "close", String(pr.number), "--repo", repo, "--delete-branch"]);
  }
}

const USAGE = `pnpm dummy-pr [feature]      open a draft pull request in the sandbox (default ${DEFAULT_FEATURE})
pnpm dummy-pr --list         list the features
pnpm dummy-pr --dry-run      make the commits in a local clone, push nothing
pnpm dummy-pr --close        close every open one and delete its branch (with --dry-run, only list them)
pnpm dummy-pr --repo o/name  use another sandbox (or set SIFT_SANDBOX_REPO)`;

const FLAGS = new Set(["--help", "-h", "--list", "--dry-run", "--close", "--repo"]);

const args = process.argv.slice(2);
try {
  // A mistyped option such as --dryrun must not fall through to a real push.
  const unknown = args.find(
    (arg, i) => arg.startsWith("-") && !FLAGS.has(arg) && args[i - 1] !== "--repo",
  );
  if (unknown !== undefined) throw new Error(`unknown option ${unknown}; see --help`);
  const positional = args.filter((arg, i) => !arg.startsWith("--") && args[i - 1] !== "--repo");
  if (args.includes("--help") || args.includes("-h")) {
    console.log(USAGE);
  } else if (args.includes("--list")) {
    for (const [name, feature] of Object.entries(FEATURES)) {
      console.log(`${name.padEnd(10)} ${feature.title}`);
    }
  } else if (args.includes("--close")) {
    close(sandboxRepo(args), args.includes("--dry-run"));
  } else {
    open(sandboxRepo(args), positional[0] ?? DEFAULT_FEATURE, args.includes("--dry-run"));
  }
} catch (error) {
  // A failing git or gh command has already printed its own error.
  console.error(`dummy-pr: ${(error as Error).message.split("\n")[0]}`);
  process.exitCode = 1;
}
