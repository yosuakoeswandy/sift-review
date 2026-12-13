// A stand-in for GitHub, so that tests need no token and no network.

import type { PrComment, ReviewThread, UserRef } from "@sift/api-types";
import { parseDiff } from "@sift/diff";
import {
  GitHubError,
  type CommentPlace,
  type GitHubClient,
  type PullRequestHead,
  type ReviewSubmission,
  type InvolvedPullRequests,
  type PullRequestDiff,
  type PullRequestFull,
  type PullRequestSnapshot,
} from "@sift/github";
import { commentLines } from "../src/comment-lines.ts";
import { TokenAccess, type GitHubAccess } from "../src/github-access.ts";
import { memoryWrites } from "../src/memory-writes.ts";

export const user = (login: string): UserRef => ({ login, avatarUrl: null });

export function snapshot(
  number: number,
  over: Partial<PullRequestSnapshot> = {},
): PullRequestSnapshot {
  return {
    nodeId: `PR_${number}`,
    repo: { nodeId: "R_shop", owner: "acme", name: "shop" },
    number,
    title: `Pull request ${number}`,
    url: `https://github.com/acme/shop/pull/${number}`,
    state: "open",
    isDraft: false,
    author: user("mira-k"),
    headRef: "feature",
    headSha: "head1",
    baseRef: "main",
    labels: [],
    assignees: [],
    checks: { total: 0, passed: 0, failed: 0, pending: 0, items: [] },
    reviews: { approvedBy: [], changesRequestedBy: [], requestedReviewers: [] },
    unresolvedThreads: 0,
    mergeable: "mergeable",
    updatedAt: "2026-11-24T15:52:00.000Z",
    ...over,
  };
}

/** What GitHub holds. Tests change it directly. */
export class FakeGitHub implements GitHubClient {
  login = "dnovak";
  pulls: PullRequestSnapshot[] = [];
  involved: InvolvedPullRequests = {
    authored: [],
    reviewRequested: [],
    assigned: [],
    reviewed: [],
  };
  /** Repositories that exist, by "owner/name", lower case. */
  repos = new Map([["acme/shop", { nodeId: "R_shop", owner: "acme", name: "shop" }]]);
  /** Node ids GitHub finds but does not describe. */
  unreadable = new Set<string>();
  /** Thrown by every call, when set. */
  down: GitHubError | null = null;
  /** Thrown when a repository's pull requests are listed, when set. */
  listError: GitHubError | null = null;
  diffText = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n";
  diffOver: Partial<PullRequestDiff> = {};
  diffError: GitHubError | null = null;
  baseSha = "base1";
  /** The text of files, by "sha:path". */
  files = new Map<string, string>();
  /** Replaces fields of what `pullRequest` returns. */
  fullOver: Partial<PullRequestFull> = {};
  calls: string[] = [];
  /** Paths ticked as viewed, by pull request node id. Pull requests not in it have "x" ticked. */
  viewed = new Map<string, Set<string>>();
  /** Thrown when a file's viewed mark is changed, when set. */
  writeError: GitHubError | null = null;
  /** When set, `snapshots` waits for it. */
  hold: Promise<void> | null = null;
  /** The person's unsubmitted review, as if started on github.com. */
  pendingReview: { url: string } | null = null;
  /** Threads and comments written to each pull request, by node id. */
  conversations = new Map<string, { threads: ReviewThread[]; comments: PrComment[] }>();
  /** Reviews submitted, in order. */
  reviews: { pullRequestId: string; review: ReviewSubmission }[] = [];
  /** Thrown by every comment or review write, when set. */
  commentError: GitHubError | null = null;

  #writes = memoryWrites({
    pulls: () => this.pulls.map((pr) => this.#full(pr)),
    viewer: () => user(this.login),
    // Against the diff GitHub has now.
    inDiff: (_pr, place) => commentLines(parseDiff(this.diffText).files, place) !== null,
    now: () => new Date("2026-12-01T12:00:00Z"),
  });

  #conversation(nodeId: string) {
    let found = this.conversations.get(nodeId);
    if (!found) this.conversations.set(nodeId, (found = { threads: [], comments: [] }));
    return found;
  }

  #full(snapshot: PullRequestSnapshot): PullRequestFull {
    const { threads, comments } = this.#conversation(snapshot.nodeId);
    return {
      snapshot,
      createdAt: "2026-11-24T15:00:00Z",
      body: "Why",
      baseSha: this.baseSha,
      additions: 1,
      deletions: 1,
      changedFiles: 1,
      commits: [],
      comments,
      threads,
      viewedFiles: [...this.#viewedOf(snapshot.nodeId)],
      pendingReview: this.pendingReview,
      withheld: [],
      ...this.fullOver,
    };
  }

  #write(name: string): void {
    this.#call(name);
    if (this.commentError) throw this.commentError;
  }

  async addThread(head: PullRequestHead, place: CommentPlace, body: string) {
    this.#write(
      `addThread ${head.number}@${head.headSha} ${place.path}:${place.side}:${place.startLine ?? ""}-${place.line ?? "file"}`,
    );
    return this.#writes.addThread(head, place, body);
  }

  async replyToThread(threadId: string, body: string) {
    this.#write(`replyToThread ${threadId}`);
    return this.#writes.replyToThread(threadId, body);
  }

  async setThreadResolved(threadId: string, resolved: boolean) {
    this.#write(`setThreadResolved ${threadId} ${resolved}`);
    return this.#writes.setThreadResolved(threadId, resolved);
  }

  async addComment(pullRequestId: string, body: string) {
    this.#write(`addComment ${pullRequestId}`);
    return this.#writes.addComment(pullRequestId, body);
  }

  async submitReview(pullRequestId: string, review: ReviewSubmission) {
    this.#write(`submitReview ${pullRequestId} ${review.event}`);
    await this.#writes.submitReview(pullRequestId, review);
    this.reviews.push({ pullRequestId, review });
  }

  #call(name: string): void {
    this.calls.push(name);
    if (this.down) throw this.down;
  }

  async viewer() {
    this.#call("viewer");
    return user(this.login);
  }

  async involvedPullRequests() {
    this.#call("involvedPullRequests");
    return this.involved;
  }

  async repository(owner: string, name: string) {
    this.#call("repository");
    const repo = this.repos.get(`${owner}/${name}`.toLowerCase());
    if (!repo) throw new GitHubError("not-found", `No repository ${owner}/${name}.`);
    return repo;
  }

  async openPullRequests(owner: string, name: string) {
    this.#call("openPullRequests");
    if (this.listError) throw this.listError;
    return this.pulls
      .filter((pr) => pr.state === "open" && pr.repo.owner === owner && pr.repo.name === name)
      .map((pr) => pr.nodeId);
  }

  async snapshots(ids: string[]) {
    this.#call("snapshots");
    if (this.hold) await this.hold;
    return this.pulls.filter((pr) => ids.includes(pr.nodeId) && !this.unreadable.has(pr.nodeId));
  }

  async pullRequest(owner: string, name: string, number: number): Promise<PullRequestFull> {
    this.#call("pullRequest");
    const found = this.pulls.find(
      (pr) =>
        pr.number === number &&
        `${pr.repo.owner}/${pr.repo.name}`.toLowerCase() === `${owner}/${name}`.toLowerCase(),
    );
    if (!found) throw new GitHubError("not-found", `No pull request ${owner}/${name}#${number}.`);
    // A copy, as each answer from GitHub is.
    return structuredClone(this.#full(found));
  }

  #viewedOf(nodeId: string): Set<string> {
    let paths = this.viewed.get(nodeId);
    if (!paths) this.viewed.set(nodeId, (paths = new Set(["x"])));
    return paths;
  }

  async setFileViewed(pullRequestId: string, path: string, viewed: boolean): Promise<void> {
    this.#call(`setFileViewed ${pullRequestId} ${path} ${viewed}`);
    if (this.writeError) throw this.writeError;
    const paths = this.#viewedOf(pullRequestId);
    if (viewed) paths.add(path);
    else paths.delete(path);
  }

  async fileText(_owner: string, _name: string, sha: string, path: string): Promise<string> {
    this.#call(`fileText ${sha} ${path}`);
    const text = this.files.get(`${sha}:${path}`);
    if (text === undefined) {
      throw new GitHubError("not-found", `GitHub has no file ${path} at that commit.`);
    }
    return text;
  }

  async diff(_owner: string, _name: string, number: number): Promise<PullRequestDiff> {
    this.#call("diff");
    if (this.diffError) throw this.diffError;
    const head = this.pulls.find((pr) => pr.number === number)?.headSha ?? "";
    return {
      text: this.diffText,
      omittedPaths: [],
      fromFiles: false,
      listedFiles: null,
      headSha: head,
      baseSha: this.baseSha,
      ...this.diffOver,
    };
  }
}

export interface FakeSetup {
  github: FakeGitHub;
  access: GitHubAccess;
  /** The token that is found; null for none. */
  setToken(token: string | null): void;
  /** Move the clock. */
  advance(ms: number): void;
  now: () => number;
}

export function fakeAccess(): FakeSetup {
  const github = new FakeGitHub();
  let token: string | null = "token";
  let time = Date.parse("2026-12-01T12:00:00Z");
  const now = () => time;
  const access = new TokenAccess({
    findToken: () =>
      token === null
        ? Promise.reject(new GitHubError("auth", "No token."))
        : Promise.resolve({ token, source: "gh" }),
    // A new object per token, as the real client is.
    createClient: () => proxy(github),
    now,
  });
  return {
    github,
    access,
    setToken: (next) => (token = next),
    advance: (ms) => (time += ms),
    now,
  };
}

export function proxy(github: FakeGitHub): GitHubClient {
  return {
    viewer: () => github.viewer(),
    involvedPullRequests: () => github.involvedPullRequests(),
    repository: (owner, name) => github.repository(owner, name),
    openPullRequests: (owner, name) => github.openPullRequests(owner, name),
    snapshots: (ids) => github.snapshots(ids),
    pullRequest: (owner, name, number) => github.pullRequest(owner, name, number),
    diff: (owner, name, number) => github.diff(owner, name, number),
    fileText: (owner, name, sha, path) => github.fileText(owner, name, sha, path),
    setFileViewed: (id, path, viewed) => github.setFileViewed(id, path, viewed),
    addThread: (head, place, body) => github.addThread(head, place, body),
    replyToThread: (id, body) => github.replyToThread(id, body),
    setThreadResolved: (id, resolved) => github.setThreadResolved(id, resolved),
    addComment: (id, body) => github.addComment(id, body),
    submitReview: (id, review) => github.submitReview(id, review),
  };
}
