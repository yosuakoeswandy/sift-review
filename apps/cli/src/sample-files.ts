// The files of the sample's repository, for the lines its diffs leave out.
// The fixture holds the repository as a git bundle; the commits after the
// fixture's own are made up and exist only as diffs, so a file at one of them
// is the file before the pull request with that commit's diff applied.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DiffFile } from "@sift/diff";
import { GitHubError } from "@sift/github";
import { splitLines } from "./file-lines.ts";
import { SAMPLE_DIR } from "./paths.ts";
import { git } from "./triage/git.ts";

/** The branch of the bundle that the sample pull request is against. */
const BASE = "refs/heads/main";

let clone: Promise<string> | null = null;

/** A bare clone of the bundle, made when first needed and removed when Sift ends. */
function repository(): Promise<string> {
  clone ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "sift-sample-repo-"));
    process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
    await git(["clone", "--quiet", "--bare", join(SAMPLE_DIR, "shop.bundle"), dir], {
      cwd: tmpdir(),
    });
    return dir;
  })();
  // Tried again the next time, when it failed.
  clone.catch(() => (clone = null));
  return clone;
}

/** The lines of a file before the pull request; none when it was not there. */
async function linesBefore(path: string): Promise<string[]> {
  const cwd = await repository();
  try {
    return splitLines(await git(["show", `${BASE}:${path}`], { cwd }));
  } catch {
    return [];
  }
}

/** The lines of a file after a diff of it, from its lines before. */
export function applyFileDiff(before: readonly string[], file: DiffFile): string[] {
  const after: string[] = [];
  // The next line of the old file not yet copied, counted from 0.
  let next = 0;
  for (const hunk of file.hunks) {
    // A hunk with no lines of the old file names the line before it.
    const first = hunk.oldLines === 0 ? hunk.oldStart : hunk.oldStart - 1;
    after.push(...before.slice(next, first));
    next = first + hunk.oldLines;
    for (const line of hunk.lines) if (line.newLine !== null) after.push(line.text);
  }
  after.push(...before.slice(next));
  return after;
}

/**
 * The text of a file of the sample at one of its commits.
 * @param files the diff of that commit against the base
 * @throws GitHubError "not-found" when the commit has no such file
 */
export async function sampleFileText(files: readonly DiffFile[], path: string): Promise<string> {
  const missing = new GitHubError("not-found", `The sample has no file ${path} at that commit.`);
  const changed = files.find((file) => file.path === path);
  if (changed?.status === "deleted" || changed?.binary) throw missing;
  const before = await linesBefore(changed?.oldPath ?? path);
  const lines = changed ? applyFileDiff(before, changed) : before;
  if (lines.length === 0) throw missing;
  return lines.map((line) => `${line}\n`).join("");
}
