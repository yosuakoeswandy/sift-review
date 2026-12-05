// Comments and reviews written to pull requests held in memory, the way GitHub
// takes them. Sample mode uses this, so the whole review can be tried without
// a token, and so do the tests' stand-in for GitHub.

import type { PrComment, ReviewThread, UserRef } from "@sift/api-types";
import {
  GitHubError,
  writeProblem,
  type CommentPlace,
  type GitHubClient,
  type PullRequestFull,
} from "@sift/github";

export type CommentWrites = Pick<
  GitHubClient,
  "addThread" | "replyToThread" | "setThreadResolved" | "addComment" | "submitReview"
>;

export interface MemoryWritesOptions {
  /** Every pull request there is. Changed in place. */
  pulls: () => PullRequestFull[];
  viewer: () => UserRef;
  /** Whether the lines of a comment are in the pull request's diff; all are, without it. */
  inDiff?: (pr: PullRequestFull, place: CommentPlace) => boolean;
  now?: () => Date;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function memoryWrites({
  pulls,
  viewer,
  inDiff = () => true,
  now = () => new Date(),
}: MemoryWritesOptions): CommentWrites {
  let next = 0;

  const byId = (pullRequestId: string) => {
    const pr = pulls().find((one) => one.snapshot.nodeId === pullRequestId);
    if (!pr) throw new GitHubError("not-found", "Not found on GitHub.", { status: 404 });
    return pr;
  };
  const threadById = (threadId: string) => {
    for (const pr of pulls()) {
      const thread = pr.threads.find((one) => one.id === threadId);
      if (thread) return { pr, thread };
    }
    throw new GitHubError("not-found", "GitHub has no such thread any more.", { status: 404 });
  };
  const noPending = (pr: PullRequestFull) => {
    if (pr.pendingReview) throw writeProblem("pending-review", { status: 422 });
  };
  const comment = (
    pr: PullRequestFull,
    body: string,
    review: PrComment["review"] = null,
  ): PrComment => {
    const n = ++next;
    return {
      id: `C_memory_${n}`,
      review,
      author: viewer(),
      body,
      createdAt: now().toISOString(),
      url: `${pr.snapshot.url}#memory-comment-${n}`,
    };
  };
  const newThread = (pr: PullRequestFull, place: CommentPlace, body: string): ReviewThread => {
    if (!inDiff(pr, place)) {
      throw writeProblem("line-not-in-diff", { status: 422, said: "could not be resolved" });
    }
    const thread: ReviewThread = {
      id: `T_memory_${++next}`,
      path: place.path,
      side: place.side,
      line: place.line,
      startLine:
        place.startLine !== null && place.startLine !== place.line ? place.startLine : null,
      isResolved: false,
      isOutdated: false,
      comments: [comment(pr, body)],
    };
    return thread;
  };
  const counted = (pr: PullRequestFull) => {
    pr.snapshot.unresolvedThreads = pr.threads.filter((thread) => !thread.isResolved).length;
  };

  return {
    async addThread(head, place, body) {
      const pr = pulls().find(
        ({ snapshot }) =>
          snapshot.number === head.number &&
          same(snapshot.repo.owner, head.owner) &&
          same(snapshot.repo.name, head.name),
      );
      if (!pr) throw new GitHubError("not-found", "Not found on GitHub.", { status: 404 });
      noPending(pr);
      const thread = newThread(pr, place, body);
      pr.threads.push(thread);
      counted(pr);
      return thread.comments[0]?.id ?? "";
    },

    async replyToThread(threadId, body) {
      const { pr, thread } = threadById(threadId);
      noPending(pr);
      thread.comments.push(comment(pr, body));
    },

    async setThreadResolved(threadId, resolved) {
      const { pr, thread } = threadById(threadId);
      thread.isResolved = resolved;
      counted(pr);
    },

    async addComment(pullRequestId, body) {
      const pr = byId(pullRequestId);
      pr.comments.push(comment(pr, body));
    },

    async submitReview(pullRequestId, review) {
      const pr = byId(pullRequestId);
      noPending(pr);
      const me = viewer();
      if (review.event !== "COMMENT" && same(pr.snapshot.author.login, me.login)) {
        throw writeProblem("own-pull-request", { status: 422 });
      }
      // All or nothing, as GitHub does it.
      const threads = review.threads.map(({ body, ...place }) => newThread(pr, place, body));
      pr.threads.push(...threads);
      counted(pr);
      const state = {
        COMMENT: "commented",
        APPROVE: "approved",
        REQUEST_CHANGES: "changes-requested",
      } as const;
      if (review.body.trim()) pr.comments.push(comment(pr, review.body, state[review.event]));
      const reviews = pr.snapshot.reviews;
      const others = (users: UserRef[]) => users.filter((user) => !same(user.login, me.login));
      reviews.requestedReviewers = others(reviews.requestedReviewers);
      if (review.event !== "COMMENT") {
        reviews.approvedBy = others(reviews.approvedBy);
        reviews.changesRequestedBy = others(reviews.changesRequestedBy);
        if (review.event === "APPROVE") reviews.approvedBy.push(me);
        else reviews.changesRequestedBy.push(me);
      }
    },
  };
}
