// What a whole triage run needs without GitHub and without an agent tool: the
// sample repository (fixtures/acme-shop-88/shop.bundle) served as GitHub would
// serve it, and the fake provider of @sift/agent answering per pull request.
// Used by the queue's tests and by the end-to-end server.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  fakeProvider,
  type AgentProvider,
  type FakeRound,
  type FakeScript,
  type SessionOptions,
} from "@sift/agent";
import type { Triage } from "@sift/api-types";
import { gitEnv } from "../src/triage/git.ts";
import type { Remote } from "../src/triage/clones.ts";

export const FIXTURE = fileURLToPath(new URL("../../../fixtures/acme-shop-88/", import.meta.url));
/** The head commit of the sample pull request. */
export const HEAD = "20565a6b885a30e5b91e657bc94c42c4116a91f1";
/** The tip of the sample's main branch. */
export const MAIN = "39dfeb9ce529a852fc0f95d6a67cea1dfc666851";
export const sampleTriage = JSON.parse(
  readFileSync(join(FIXTURE, "sift-triage.json"), "utf8"),
) as Triage;

/**
 * Git with Sift's isolated configuration. That configuration has no identity,
 * so commits name a made-up one; git would otherwise guess one from the
 * operating system, which fails where the account has no full name (CI).
 */
const gitIn = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    env: {
      ...gitEnv(null),
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
    encoding: "utf8",
  }).trim();

/**
 * A bare repository at `<dir>/github/acme/shop.git` that serves the sample as
 * GitHub would, with the head of each of `numbers` under refs/pull/<n>/head.
 */
export function sampleSource(dir: string, numbers: number[]): string {
  const path = join(dir, "github", "acme", "shop.git");
  mkdirSync(join(path, ".."), { recursive: true });
  gitIn(dir, "clone", "--quiet", "--mirror", join(FIXTURE, "shop.bundle"), path);
  for (const number of numbers) gitIn(path, "update-ref", `refs/pull/${number}/head`, HEAD);
  // What a partial clone over file:// needs from the server.
  gitIn(path, "config", "uploadpack.allowFilter", "true");
  gitIn(path, "config", "uploadpack.allowAnySHA1InWant", "true");
  return path;
}

/** A new commit on top of the sample's head with the same files, as pushed to pull request `number`. */
export function pushTo(source: string, number: number, message = "Push"): string {
  const parent = gitIn(source, "rev-parse", `refs/pull/${number}/head`);
  const sha = gitIn(source, "commit-tree", `${parent}^{tree}`, "-p", parent, "-m", message);
  gitIn(source, "update-ref", `refs/pull/${number}/head`, sha);
  return sha;
}

/** Where a run fetches from: the repositories under `<dir>/github`. */
export function fileRemote(dir: string) {
  return (owner: string, name: string, token: string): Remote => ({
    url: `file://${join(dir, "github", owner, `${name}.git`)}`,
    origin: "file://",
    token,
  });
}

/** The pull request a session is for, from the pr.json in its input folder. */
export function sessionTarget(options: SessionOptions): { number: number; headSha: string } {
  const input = options.readDirs[0] ?? "";
  const pr = JSON.parse(readFileSync(join(input, "pr.json"), "utf8")) as {
    number: number;
    headRefOid: string;
  };
  return { number: pr.number, headSha: pr.headRefOid };
}

/** A round that writes the sample's triage, as a triage of the session's pull request and head. */
export const writesTriage: FakeRound = {
  write: (options) => {
    const { number, headSha } = sessionTarget(options);
    return { ...sampleTriage, pr: { ...sampleTriage.pr, number, headSha } };
  },
};

export interface ByPullRequest extends AgentProvider {
  /** The pull request of each session, in the order they started. */
  readonly started: number[];
  /** How many sessions are running now, and the most there ever were at once. */
  readonly running: { now: number; most: number };
}

/**
 * The fake provider, with a script chosen per pull request each time a
 * session starts. `script` gets the pull request's number and how many
 * sessions it had before this one.
 */
export function fakeAgentByPullRequest(
  script: (number: number, before: number) => FakeScript,
  check?: FakeScript["check"],
): ByPullRequest {
  const base = fakeProvider({ rounds: [], check });
  const started: number[] = [];
  const running = { now: 0, most: 0 };
  return {
    ...base,
    check: () => base.check(),
    started,
    running,
    session(options) {
      const { number } = sessionTarget(options);
      const before = started.filter((n) => n === number).length;
      started.push(number);
      const inner = fakeProvider(script(number, before)).session(options);
      return {
        id: inner.id,
        async send(prompt) {
          running.now++;
          running.most = Math.max(running.most, running.now);
          try {
            return await inner.send(prompt);
          } finally {
            running.now--;
          }
        },
      };
    },
  };
}
