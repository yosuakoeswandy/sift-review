// What the agent reads: the diff of record from the clone, pr.json in the shape of `gh pr view
// --json`, and the owner guidance as it is at the merge base.

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { CheckItem } from "@sift/api-types";
import type { ParsedDiff } from "@sift/diff";
import type { PullRequestFull } from "@sift/github";
import { git } from "./git.ts";
import type { Remote } from "./clones.ts";

/**
 * The diff of record: from the merge base to the head, with renames found.
 * Flags are spelled out so that nothing in git's defaults or the person's
 * settings changes the text.
 */
export async function diffOfRecord(
  clone: string,
  mergeBase: string,
  headSha: string,
  remote: Remote,
  signal?: AbortSignal,
): Promise<string> {
  const bytes = await git(
    [
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--find-renames",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      mergeBase,
      headSha,
    ],
    // Reading both sides fetches their file contents, so this needs the token.
    { cwd: clone, token: remote.token, origin: remote.origin, signal, binary: true },
  );
  return bytes.toString("utf8");
}

/** The files the skill treats as owner guidance, wherever git keeps them. */
export const GUIDANCE_PATHS = [
  "CLAUDE.md",
  "REVIEW.md",
  ".sift/review.md",
  "CODEOWNERS",
  ".github/CODEOWNERS",
  "docs/CODEOWNERS",
];

const MAX_GUIDANCE_BYTES = 256 * 1024;

/** Copy the guidance files that exist at `commit` into `dir`, keeping their paths. Returns the paths copied. */
export async function copyGuidance(
  clone: string,
  commit: string,
  dir: string,
  remote: Remote,
  signal?: AbortSignal,
): Promise<string[]> {
  mkdirSync(dir, { recursive: true });
  const listed = await git(["ls-tree", "-r", "-z", commit, "--", ...GUIDANCE_PATHS], {
    cwd: clone,
    signal,
  });
  const copied: string[] = [];
  for (const entry of listed.split("\0").filter(Boolean)) {
    // "<mode> blob <sha>\t<path>"
    const [meta, path] = entry.split("\t");
    const [, type, sha] = meta?.trim().split(/\s+/) ?? [];
    if (!path || type !== "blob" || !sha) continue;
    const content = await git(["cat-file", "blob", sha], {
      cwd: clone,
      token: remote.token,
      origin: remote.origin,
      signal,
      binary: true,
    });
    if (content.length > MAX_GUIDANCE_BYTES) continue;
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
    copied.push(path);
  }
  return copied;
}

const STATE = { open: "OPEN", closed: "CLOSED", merged: "MERGED" } as const;

function rollup(item: CheckItem) {
  switch (item.status) {
    case "pending":
      return { name: item.name, status: "IN_PROGRESS", conclusion: null };
    case "passed":
      return { name: item.name, status: "COMPLETED", conclusion: "SUCCESS" };
    case "failed":
      return { name: item.name, status: "COMPLETED", conclusion: "FAILURE" };
    case "skipped":
      return { name: item.name, status: "COMPLETED", conclusion: "SKIPPED" };
    case "neutral":
      return { name: item.name, status: "COMPLETED", conclusion: "NEUTRAL" };
  }
}

/** pr.json: the fields of `gh pr view --json` that the skill reads, for the head Sift fetched. */
export function prJson(full: PullRequestFull, diff: ParsedDiff, headSha: string, baseSha: string) {
  const pr = full.snapshot;
  return {
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: STATE[pr.state],
    isDraft: pr.isDraft,
    author: { login: pr.author.login },
    baseRefName: pr.baseRef,
    baseRefOid: baseSha,
    headRefName: pr.headRef,
    headRefOid: headSha,
    createdAt: full.createdAt,
    updatedAt: pr.updatedAt,
    additions: full.additions,
    deletions: full.deletions,
    changedFiles: full.changedFiles,
    labels: pr.labels.map((label) => ({ name: label.name })),
    files: diff.files.map((file) => ({
      path: file.path,
      additions: file.additions,
      deletions: file.deletions,
    })),
    commits: full.commits.map((commit) => ({
      oid: commit.sha,
      messageHeadline: commit.messageHeadline,
      authoredDate: commit.authoredAt,
      authors: commit.author ? [{ login: commit.author.login }] : [],
    })),
    statusCheckRollup: pr.checks.items.map(rollup),
    body: full.body,
  };
}
