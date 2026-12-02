// From GitHub's GraphQL shapes to the types the web app gets.

import type {
  CheckItem,
  CheckStatus,
  CheckSummary,
  PrComment,
  PrCommit,
  PullRequestState,
  ReviewSummary,
  ReviewThread,
  UserRef,
} from "@sift/api-types";
import type {
  GqlActor,
  GqlCheck,
  GqlComment,
  GqlCommitNode,
  GqlPullRequestRow,
  GqlReview,
  GqlReviewer,
  GqlThread,
  GqlThreadCount,
} from "./queries.ts";
import type { PullRequestSnapshot } from "./client.ts";

/** GitHub's own stand-in for a deleted account. */
const GHOST: UserRef = { login: "ghost", avatarUrl: null };

/** The entries of a GraphQL list, without the ones the token may not read. */
export function present<T>(nodes: (T | null)[] | null | undefined): T[] {
  return (nodes ?? []).filter((node): node is T => node !== null);
}

export function toUser(actor: GqlActor): UserRef {
  return { login: actor.login, avatarUrl: actor.avatarUrl };
}

function toUserOrGhost(actor: GqlActor | null): UserRef {
  return actor ? toUser(actor) : GHOST;
}

function toReviewer(reviewer: GqlReviewer): UserRef | null {
  // A team is shown by its full name, "acme/web".
  const login = reviewer.login ?? reviewer.combinedSlug;
  return login ? { login, avatarUrl: reviewer.avatarUrl ?? null } : null;
}

/** Links to checks are set by whoever reports the check; only web addresses are passed on. */
function webUrl(url: string | null): string | null {
  return url !== null && /^https?:\/\//i.test(url) ? url : null;
}

function checkRunStatus(status: string, conclusion: string | null): CheckStatus {
  if (status !== "COMPLETED") return "pending";
  switch (conclusion) {
    case "SUCCESS":
      return "passed";
    case "SKIPPED":
      return "skipped";
    case "NEUTRAL":
    case "STALE":
      return "neutral";
    default:
      // FAILURE, TIMED_OUT, CANCELLED, ACTION_REQUIRED, STARTUP_FAILURE
      return "failed";
  }
}

function contextStatus(state: string): CheckStatus {
  if (state === "SUCCESS") return "passed";
  return state === "PENDING" || state === "EXPECTED" ? "pending" : "failed";
}

function seconds(from: string | null, to: string | null): number | null {
  if (!from || !to) return null;
  const value = Math.round((Date.parse(to) - Date.parse(from)) / 1000);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Checks of a commit, in a fixed order. GitHub lists every attempt of a check
 * that was run again; only the newest one counts.
 */
export function toCheckSummary(checks: GqlCheck[]): CheckSummary {
  const newest = new Map<string, { item: CheckItem; at: string }>();
  for (const check of checks) {
    let key: string;
    let at: string;
    let item: CheckItem;
    if (check.__typename === "CheckRun") {
      const run = check.checkSuite?.workflowRun;
      key = ["run", check.checkSuite?.app?.slug, run?.workflow.name, run?.event, check.name].join(
        "\0",
      );
      // A run that has not started yet is newer than any that has.
      at = check.startedAt ?? "9999";
      item = {
        name: run ? `${run.workflow.name} / ${check.name}` : check.name,
        status: checkRunStatus(check.status, check.conclusion),
        url: webUrl(check.detailsUrl),
        durationSeconds: seconds(check.startedAt, check.completedAt),
      };
    } else {
      key = `status\0${check.context}`;
      at = check.createdAt;
      item = {
        name: check.context,
        status: contextStatus(check.state),
        url: webUrl(check.targetUrl),
        durationSeconds: null,
      };
    }
    const seen = newest.get(key);
    if (!seen || at >= seen.at) newest.set(key, { item, at });
  }

  const items = [...newest.values()]
    .map((entry) => entry.item)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const count = (status: CheckStatus) => items.filter((item) => item.status === status).length;
  const [passed, failed, pending] = [count("passed"), count("failed"), count("pending")];
  return { total: passed + failed + pending, passed, failed, pending, items };
}

export function toReviewSummary(pr: GqlPullRequestRow): ReviewSummary {
  const reviews = present(pr.latestOpinionatedReviews?.nodes);
  const by = (state: string) =>
    reviews
      .filter((review) => review.state === state)
      .map((review) => toUserOrGhost(review.author));
  return {
    approvedBy: by("APPROVED"),
    changesRequestedBy: by("CHANGES_REQUESTED"),
    requestedReviewers: present(pr.reviewRequests?.nodes)
      .map((request) => request.requestedReviewer && toReviewer(request.requestedReviewer))
      .filter((user): user is UserRef => user !== null),
  };
}

/** Threads with something unresolved in them. A thread of the person's own unsubmitted review does not count. */
export function countUnresolved(threads: GqlThreadCount[]): number {
  return threads.filter(
    (thread) => !thread.isResolved && present(thread.comments?.nodes)[0]?.state !== "PENDING",
  ).length;
}

const STATES: Record<GqlPullRequestRow["state"], PullRequestState> = {
  OPEN: "open",
  CLOSED: "closed",
  MERGED: "merged",
};

/** The inbox fields, given the complete lists of checks and review threads. */
export function toSnapshot(
  pr: GqlPullRequestRow,
  checks: GqlCheck[],
  threads: GqlThreadCount[],
): PullRequestSnapshot {
  return {
    nodeId: pr.id,
    repo: {
      nodeId: pr.repository.id,
      owner: pr.repository.owner.login,
      name: pr.repository.name,
    },
    number: pr.number,
    title: pr.title,
    url: pr.url,
    state: STATES[pr.state],
    isDraft: pr.isDraft,
    author: toUserOrGhost(pr.author),
    headRef: pr.headRefName,
    headSha: pr.headRefOid,
    baseRef: pr.baseRefName,
    labels: present(pr.labels?.nodes).map(({ name, color }) => ({ name, color })),
    assignees: present(pr.assignees?.nodes).map(toUser),
    checks: toCheckSummary(checks),
    reviews: toReviewSummary(pr),
    unresolvedThreads: countUnresolved(threads),
    mergeable:
      pr.mergeable === "MERGEABLE"
        ? "mergeable"
        : pr.mergeable === "CONFLICTING"
          ? "conflicting"
          : "unknown",
    updatedAt: pr.updatedAt,
  };
}

export function toCommit({ commit }: GqlCommitNode): PrCommit {
  const { author } = commit;
  return {
    sha: commit.oid,
    messageHeadline: commit.messageHeadline,
    // A commit whose email belongs to no account still has a name.
    author: author?.user
      ? toUser(author.user)
      : author?.name
        ? { login: author.name, avatarUrl: author.avatarUrl }
        : null,
    authoredAt: commit.authoredDate,
  };
}

const REVIEW_STATES: Record<string, PrComment["review"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes-requested",
  COMMENTED: "commented",
  DISMISSED: "dismissed",
};

function toComment(comment: GqlComment): PrComment {
  return {
    id: comment.id,
    review: null,
    author: comment.author ? toUser(comment.author) : null,
    body: comment.body,
    createdAt: comment.createdAt,
    url: comment.url,
  };
}

/** Comments on the pull request and the texts of submitted reviews, oldest first. */
export function toComments(comments: GqlComment[], reviews: GqlReview[]): PrComment[] {
  const fromReviews = reviews.flatMap((review): PrComment[] => {
    const state = REVIEW_STATES[review.state];
    // A review without a text says nothing that the review summary and the threads do not.
    if (!state || !review.submittedAt || !review.body.trim()) return [];
    return [
      {
        id: review.id,
        review: state,
        author: review.author ? toUser(review.author) : null,
        body: review.body,
        createdAt: review.submittedAt,
        url: review.url,
      },
    ];
  });
  return [...comments.map(toComment), ...fromReviews].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt),
  );
}

/** A thread without the person's own unsubmitted comments; null when nothing is left. */
export function toThread(thread: GqlThread): ReviewThread | null {
  const comments = present(thread.comments.nodes).filter((comment) => comment.state !== "PENDING");
  if (comments.length === 0) return null;
  return {
    id: thread.id,
    path: thread.path,
    side: thread.diffSide,
    line: thread.line,
    startLine: thread.startLine,
    isResolved: thread.isResolved,
    isOutdated: thread.isOutdated,
    comments: comments.map(toComment),
  };
}
