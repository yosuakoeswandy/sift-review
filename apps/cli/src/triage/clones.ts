// Sift's own clones: one bare clone per repository under <data dir>/repos/<owner>/<name>/.git, without file contents until
// they are needed, and one worktree per run. Sift never touches a checkout the
// person works in.

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { git, GitError } from "./git.ts";

export interface Remote {
  /** The address git fetches from. */
  url: string;
  /** What the token is for: the scheme and host of `url`. */
  origin: string;
  token: string | null;
}

/** github.com over HTTPS. */
export function githubRemote(owner: string, name: string, token: string | null): Remote {
  return { url: `https://github.com/${owner}/${name}.git`, origin: "https://github.com", token };
}

const NAME = /^[A-Za-z0-9._-]+$/;

/**
 * Where the clone of a repository lives: a bare repository in a folder named
 * `.git`. Claude Code runs read-only git commands in a worktree only when the
 * worktree's git folder is inside a `.git` folder, and refuses them otherwise.
 * Refuses names that could leave the repos folder.
 */
export function clonePath(reposDir: string, owner: string, name: string): string {
  for (const part of [owner, name]) {
    if (!NAME.test(part) || part === "." || part === "..") {
      throw new Error(`"${owner}/${name}" is not a GitHub repository name.`);
    }
  }
  return join(reposDir, owner, name, ".git");
}

async function isUsable(path: string, url: string, signal?: AbortSignal): Promise<boolean> {
  if (!existsSync(path)) return false;
  try {
    const bare = await git(["rev-parse", "--is-bare-repository"], { cwd: path, signal });
    const remote = await git(["config", "--get", "remote.origin.url"], { cwd: path, signal });
    return bare.trim() === "true" && remote.trim() === url;
  } catch (error) {
    if (error instanceof GitError) return false;
    throw error;
  }
}

async function create(path: string, url: string, signal?: AbortSignal): Promise<void> {
  rmSync(path, { recursive: true, force: true });
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  await git(["init", "--bare", "--quiet", path], { cwd: dirname(path), signal });
  // A partial clone: commits and trees now, file contents when something reads them.
  for (const [key, value] of [
    ["core.repositoryformatversion", "1"],
    ["extensions.partialClone", "origin"],
    ["remote.origin.url", url],
    ["remote.origin.promisor", "true"],
    ["remote.origin.partialclonefilter", "blob:none"],
    // Git must not tidy the clone up while a run reads it.
    ["gc.auto", "0"],
  ] as const) {
    await git(["config", key, value], { cwd: path, signal });
  }
}

export interface Fetched {
  clone: string;
  headSha: string;
  baseSha: string;
  mergeBase: string;
}

/**
 * Create or update the clone and fetch the pull request's head and its base
 * branch. The head comes from the base repository's `refs/pull/<n>/head`, so
 * a pull request from a fork needs nothing else. A clone that git cannot use
 * is made again.
 */
export async function fetchPullRequest(options: {
  reposDir: string;
  owner: string;
  name: string;
  number: number;
  baseRef: string;
  /**
   * The base commit GitHub reports. For a merged pull request it is the base
   * as it was at the merge, when the branch has since moved past the head.
   */
  baseSha?: string;
  remote: Remote;
  signal?: AbortSignal;
}): Promise<Fetched> {
  const { remote, signal } = options;
  const path = clonePath(options.reposDir, options.owner, options.name);
  const pull = `refs/sift/pull/${options.number}`;
  const base = `refs/sift/base/${options.baseRef}`;
  const run = (args: string[]) =>
    git(args, { cwd: path, token: remote.token, origin: remote.origin, signal });

  /** GitHub's base commit when the clone has it or can fetch it, else the branch's tip. */
  const chooseBase = async (tip: string): Promise<string> => {
    const wanted = options.baseSha;
    if (!wanted || wanted === tip || !/^[0-9a-f]{40}$/.test(wanted)) return tip;
    const has = () =>
      run(["cat-file", "-e", `${wanted}^{commit}`]).then(
        () => true,
        () => false,
      );
    if (await has()) return wanted;
    try {
      await run([
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        "--filter=blob:none",
        "origin",
        wanted,
      ]);
    } catch (error) {
      if (!(error instanceof GitError)) throw error;
    }
    return (await has()) ? wanted : tip;
  };

  const attempt = async (): Promise<Fetched> => {
    if (!(await isUsable(path, remote.url, signal))) await create(path, remote.url, signal);
    await run(["worktree", "prune"]);
    await run([
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      "--filter=blob:none",
      "origin",
      `+refs/pull/${options.number}/head:${pull}`,
      `+refs/heads/${options.baseRef}:${base}`,
    ]);
    const headSha = (await run(["rev-parse", "--verify", `${pull}^{commit}`])).trim();
    const baseSha = await chooseBase(
      (await run(["rev-parse", "--verify", `${base}^{commit}`])).trim(),
    );
    const mergeBase = (await run(["merge-base", baseSha, headSha])).trim();
    return { clone: path, headSha, baseSha, mergeBase };
  };

  try {
    return await attempt();
  } catch (error) {
    // Access and network problems are not the clone's fault; anything else may be.
    if (!(error instanceof GitError) || error.kind !== "other") throw error;
    rmSync(path, { recursive: true, force: true });
    return attempt();
  }
}

/** Blobs per fetch, so that the command line stays short. */
const BLOBS_PER_FETCH = 500;

/**
 * Fetch the file contents that the pull request's own commits introduce, in a
 * few batches. The agent has no network, so without them `git show <commit>`
 * and `git log -p` fail in the checkout. Returns how many were fetched.
 */
export async function prefetchCommits(
  clone: string,
  mergeBase: string,
  headSha: string,
  remote: Remote,
  signal?: AbortSignal,
): Promise<number> {
  const listed = await git(["rev-list", "--objects", "--missing=print", `^${mergeBase}`, headSha], {
    cwd: clone,
    signal,
  });
  const missing = listed
    .split("\n")
    .filter((line) => line.startsWith("?"))
    .map((line) => line.slice(1).trim());
  for (let i = 0; i < missing.length; i += BLOBS_PER_FETCH) {
    await git(
      [
        "-c",
        "fetch.negotiationAlgorithm=noop",
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        "--recurse-submodules=no",
        "--filter=blob:none",
        "origin",
        ...missing.slice(i, i + BLOBS_PER_FETCH),
      ],
      { cwd: clone, token: remote.token, origin: remote.origin, signal },
    );
  }
  return missing.length;
}

/** Check out a commit in a new worktree at `path`, which must not exist yet. */
export async function addWorktree(
  clone: string,
  path: string,
  sha: string,
  remote: Remote,
  signal?: AbortSignal,
): Promise<void> {
  if (existsSync(path)) throw new Error(`${path} already exists; two runs never share a worktree.`);
  mkdirSync(dirname(path), { recursive: true });
  // Checking out fetches the head's file contents, so this needs the token.
  await git(["worktree", "add", "--quiet", "--detach", path, sha], {
    cwd: clone,
    token: remote.token,
    origin: remote.origin,
    signal,
  });
}

/** Remove a worktree, whatever state it is in. Never throws. */
export async function removeWorktree(clone: string, path: string): Promise<void> {
  try {
    await git(["worktree", "remove", "--force", "--force", path], { cwd: clone });
  } catch {
    // Removed below.
  }
  rmSync(path, { recursive: true, force: true });
  try {
    await git(["worktree", "prune"], { cwd: clone });
  } catch {
    // The next run prunes it.
  }
}
