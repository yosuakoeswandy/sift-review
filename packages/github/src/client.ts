// Reads from GitHub with whatever token it is given.

import { Octokit } from "@octokit/core";
import { GraphqlResponseError } from "@octokit/graphql";
import { RequestError } from "@octokit/request-error";
import type {
  CheckSummary,
  IsoDateTime,
  LabelRef,
  MergeableState,
  PrComment,
  PrCommit,
  PullRequestState,
  ReviewSummary,
  ReviewThread,
  UserRef,
} from "@sift/api-types";
import { diffFromFiles, type DiffText, type RestFile } from "./diff-text.ts";
import { GitHubError, isWithheld, toGitHubError } from "./errors.ts";
import { present, toComments, toCommit, toSnapshot, toThread, toUser } from "./map.ts";
import * as q from "./queries.ts";

export interface RepoIdentity {
  /** GitHub's node id; survives renames. */
  nodeId: string;
  owner: string;
  name: string;
}

/** The fields of a pull request that the inbox shows. */
export interface PullRequestSnapshot {
  nodeId: string;
  repo: RepoIdentity;
  number: number;
  title: string;
  url: string;
  state: PullRequestState;
  isDraft: boolean;
  author: UserRef;
  headRef: string;
  headSha: string;
  baseRef: string;
  labels: LabelRef[];
  assignees: UserRef[];
  checks: CheckSummary;
  reviews: ReviewSummary;
  unresolvedThreads: number;
  mergeable: MergeableState;
  updatedAt: IsoDateTime;
}

export interface PullRequestFull {
  snapshot: PullRequestSnapshot;
  createdAt: IsoDateTime;
  body: string;
  baseSha: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  commits: PrCommit[];
  comments: PrComment[];
  threads: ReviewThread[];
  /** Paths the viewer ticked as viewed. */
  viewedFiles: string[];
  /** The viewer's own unsubmitted review, started on GitHub. */
  pendingReview: { url: string } | null;
  /** Parts GitHub withheld because the token may not read them: "commits" (and with them the checks). */
  withheld: string[];
}

/** Where a comment goes: lines of one side, or with `line` null the file as a whole. */
export interface CommentPlace {
  path: string;
  side: "LEFT" | "RIGHT";
  line: number | null;
  /** The first line when it covers several, on the same side; otherwise null. */
  startLine: number | null;
}

/** A pull request at the head commit that a comment's lines refer to. */
export interface PullRequestHead {
  owner: string;
  name: string;
  number: number;
  headSha: string;
}

/** A comment of a review: always on lines. */
export interface ReviewThreadInput {
  path: string;
  side: "LEFT" | "RIGHT";
  line: number;
  startLine: number | null;
  body: string;
}

export interface ReviewSubmission {
  /** The head commit the comments' lines refer to. */
  commitOid: string;
  event: "COMMENT" | "APPROVE" | "REQUEST_CHANGES";
  body: string;
  threads: ReviewThreadInput[];
}

export interface PullRequestDiff extends DiffText {
  headSha: string;
  baseSha: string;
  /** True when it was put together file by file, because GitHub did not send it as one text. */
  fromFiles: boolean;
  /** Number of files GitHub listed; only set when `fromFiles`. */
  listedFiles: number | null;
}

/** Node ids of open pull requests, by how they involve a person. */
export interface InvolvedPullRequests {
  authored: string[];
  reviewRequested: string[];
  assigned: string[];
  /** Not their own, and they submitted a review. GitHub drops the review request then. */
  reviewed: string[];
}

export interface GitHubClient {
  viewer(): Promise<UserRef>;
  involvedPullRequests(login: string): Promise<InvolvedPullRequests>;
  /** The repository as GitHub spells it. */
  repository(owner: string, name: string): Promise<RepoIdentity>;
  /** Node ids of the most recently updated open pull requests of a repository, at most 100. */
  openPullRequests(owner: string, name: string): Promise<string[]>;
  /** Inbox fields of these pull requests; those that cannot be read are left out. */
  snapshots(nodeIds: string[]): Promise<PullRequestSnapshot[]>;
  pullRequest(owner: string, name: string, number: number): Promise<PullRequestFull>;
  diff(owner: string, name: string, number: number): Promise<PullRequestDiff>;
  /**
   * The text of a file as it is at a commit, for the lines of it that a diff leaves out.
   * @param sha the commit's full id
   * @throws GitHubError "not-found" when the commit has no such file, or it is not text
   */
  fileText(owner: string, name: string, sha: string, path: string): Promise<string>;
  /**
   * Tick a file of a pull request as viewed for the token's user, or untick
   * it, with GitHub's own mark, so that it also shows on github.com.
   * @param pullRequestId the pull request's node id
   */
  setFileViewed(pullRequestId: string, path: string, viewed: boolean): Promise<void>;
  /**
   * A comment on lines, or on a file, sent at once as a new thread. GitHub
   * refuses it while the person has a pending review, and leaves that alone.
   * @returns the node id of the new comment, the first of its thread
   */
  addThread(pr: PullRequestHead, place: CommentPlace, body: string): Promise<string>;
  /** A reply in a thread, sent at once. Refused, like a thread, while the person has a pending review. */
  replyToThread(threadId: string, body: string): Promise<void>;
  setThreadResolved(threadId: string, resolved: boolean): Promise<void>;
  /** A comment on the pull request as a whole. */
  addComment(pullRequestId: string, body: string): Promise<void>;
  /** Create a review with its comments and submit it, in one request. */
  submitReview(pullRequestId: string, review: ReviewSubmission): Promise<void>;
}

export interface ClientOptions {
  /** Replaces the global fetch, for tests. */
  fetch?: typeof fetch;
  /**
   * What kind of token it is: a person's own ("personal", from `gh` or
   * GITHUB_TOKEN), or a user token of Sift's GitHub App ("app"). It decides
   * what a refusal tells the person to change.
   */
  tokenKind?: TokenKind;
}

export type TokenKind = "personal" | "app";

/** Pull requests per search. A longer inbox is not one anybody reads. */
const MAX_SEARCH_RESULTS = 300;
/** Pull requests asked for in one request. Larger batches run into GitHub's time limit. */
const ROWS_PER_REQUEST = 20;
/** GitHub lists at most 3000 files of a pull request. */
const MAX_FILE_PAGES = 30;
/** Pages of one list of a pull request, so that a list that never ends cannot hold Sift up. */
const MAX_PAGES = 40;
const REQUEST_TIMEOUT_MS = 30_000;

export function createGitHubClient(token: string, options: ClientOptions = {}): GitHubClient {
  const doFetch = options.fetch ?? fetch;
  const tokenKind = options.tokenKind ?? "personal";
  const octokit = new Octokit({
    auth: token,
    userAgent: "sift",
    request: {
      // Octokit takes a body that breaks off for an empty one. Reading it
      // here makes that a failed request.
      fetch: async (url: string, init: RequestInit) => {
        const response = await doFetch(url, {
          ...init,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const body = await response.arrayBuffer();
        return new Response(body.byteLength > 0 ? body : null, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers,
        });
      },
    },
    // Octokit logs deprecations and retries on the console by default.
    log: { debug: noop, info: noop, warn: noop, error: noop },
  });

  /**
   * Run a query. When GitHub withholds parts that the token may not read, the
   * rest is returned and those parts are null in it. With any other error the
   * data is not used: what is missing from it would look like it is not there.
   */
  async function graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    try {
      const data = await octokit.graphql<T | null | undefined>(query, variables);
      if (!data) throw new GitHubError("unavailable", "GitHub's answer could not be read.");
      return data;
    } catch (error) {
      if (error instanceof GraphqlResponseError) {
        const data = error.data as T | null | undefined;
        const withheld = error.errors?.every((e) => isWithheld(e.type));
        const usable = data && Object.values(data).some((value) => value !== null);
        if (usable && withheld) return data;
      }
      throw toGitHubError(error);
    }
  }

  /** The rest of a list after its first page. */
  async function rest<T>(
    first: q.Connection<T> | null | undefined,
    next: (after: string) => Promise<q.Connection<T> | null | undefined>,
  ): Promise<T[]> {
    const out = present(first?.nodes);
    let page = first;
    for (let n = 1; n < MAX_PAGES && page?.pageInfo.hasNextPage; n++) {
      const after = page.pageInfo.endCursor;
      if (after === null) break;
      page = await next(after);
      out.push(...present(page?.nodes));
    }
    return out;
  }

  async function listPage<T>(pr: { id: string }, list: q.PagedList, after: string | null) {
    const data = await graphql<{ node: { page: q.Connection<T> | null } | null }>(
      q.pageQuery(list),
      { id: pr.id, after },
    );
    return data.node?.page;
  }

  function all<T>(pr: { id: string }, list: q.PagedList, first: q.Connection<T> | null) {
    return rest(first, (after) => listPage<T>(pr, list, after));
  }

  /** A request of a write. What GitHub refuses is said in words that fit a write. */
  function refused<T>(request: Promise<T>): Promise<T> {
    return request.catch((error: unknown) => {
      throw writeRefusal(error, tokenKind);
    });
  }

  /** A mutation, or a query a write needs. */
  function write<T>(mutation: string, variables: Record<string, unknown>): Promise<T> {
    return refused(graphql<T>(mutation, variables));
  }

  async function threadCounts(pr: q.GqlPullRequestRow): Promise<q.GqlThreadCount[]> {
    if (!pr.pendingReviews?.totalCount) return all(pr, "threadCounts", pr.reviewThreads);
    // Threads of the viewer's unsubmitted review are among them; see which.
    const first = await listPage<q.GqlThreadCount>(pr, "threadStates", null);
    return all(pr, "threadStates", first ?? null);
  }

  async function snapshot(pr: q.GqlPullRequestRow): Promise<PullRequestSnapshot> {
    type Checks = Pick<q.GqlPullRequestRow, "commits">;
    const contexts = (node: Checks | null) =>
      node?.commits?.nodes?.[0]?.commit.statusCheckRollup?.contexts;
    const [checks, threads] = await Promise.all([
      rest(contexts(pr), async (after) => {
        const data = await graphql<{ node: Checks | null }>(q.CHECKS_PAGE, { id: pr.id, after });
        return contexts(data.node);
      }),
      threadCounts(pr),
    ]);
    return toSnapshot(pr, checks, threads);
  }

  async function search(query: string): Promise<string[]> {
    const ids: string[] = [];
    let after: string | null = null;
    do {
      const data: { search: q.Connection<{ id?: string }> } = await graphql(q.SEARCH, {
        q: query,
        after,
      });
      for (const node of present(data.search.nodes)) if (node.id) ids.push(node.id);
      after = data.search.pageInfo.hasNextPage ? data.search.pageInfo.endCursor : null;
    } while (after !== null && ids.length < MAX_SEARCH_RESULTS);
    return ids.slice(0, MAX_SEARCH_RESULTS);
  }

  /** @param skipped gets the problem of each pull request that had to be left out */
  async function rows(ids: string[], skipped: GitHubError[]): Promise<PullRequestSnapshot[]> {
    try {
      const data = await graphql<{ nodes: (q.GqlPullRequestRow | null)[] }>(q.ROWS, { ids });
      const found = present(data.nodes).filter((node) => node.__typename === "PullRequest");
      return await Promise.all(found.map(snapshot));
    } catch (error) {
      const problem = toGitHubError(error);
      // Every id was unreadable.
      if (problem.kind === "not-found") return [];
      // GitHub gives up on a request that takes too long or too much; ask for
      // less at a time. It says so with a 5xx status or with 200 and an error.
      const answered = problem.kind === "unavailable" && problem.status === 200;
      const tooMuch = answered || (problem.kind === "unavailable" && (problem.status ?? 0) >= 500);
      if (!tooMuch) throw problem;
      if (ids.length === 1) {
        // One pull request that GitHub cannot describe must not hide the rest.
        if (!answered) throw problem;
        skipped.push(problem);
        return [];
      }
      const half = Math.ceil(ids.length / 2);
      return [
        ...(await rows(ids.slice(0, half), skipped)),
        ...(await rows(ids.slice(half), skipped)),
      ];
    }
  }

  async function heads(owner: string, name: string, number: number) {
    const data = await graphql<{
      repository: { pullRequest: { headRefOid: string; baseRefOid: string } | null } | null;
    }>(q.HEAD, { owner, name, number }).catch((error: unknown) => {
      throw orNotFound(error, notFound(owner, name, number));
    });
    const pr = data.repository?.pullRequest;
    if (!pr) throw notFound(owner, name, number);
    return pr;
  }

  async function diffText(
    owner: string,
    name: string,
    number: number,
  ): Promise<Omit<PullRequestDiff, "headSha" | "baseSha">> {
    const params = { owner, repo: name, pull_number: number };
    try {
      const response = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
        ...params,
        mediaType: { format: "diff" },
      });
      // With the diff format the body is text, which Octokit's types do not say.
      const text = response.data as unknown as string;
      return { text, omittedPaths: [], fromFiles: false, listedFiles: null };
    } catch (error) {
      const problem = toGitHubError(error);
      // 406: too many files or lines. 422 and 5xx: GitHub could not compute it.
      const tooLarge =
        problem.status === 406 || problem.status === 422 || (problem.status ?? 0) >= 500;
      if (!tooLarge) throw problem;
    }
    const files: RestFile[] = [];
    for (let page = 1; page <= MAX_FILE_PAGES; page++) {
      const response = await octokit
        .request("GET /repos/{owner}/{repo}/pulls/{pull_number}/files", {
          ...params,
          per_page: 100,
          page,
        })
        .catch((error: unknown) => {
          throw toGitHubError(error);
        });
      files.push(...response.data);
      if (response.data.length < 100) break;
    }
    return { ...diffFromFiles(files), fromFiles: true, listedFiles: files.length };
  }

  return {
    async viewer() {
      const data = await graphql<{ viewer: q.GqlActor }>(q.VIEWER);
      return toUser(data.viewer);
    },

    async involvedPullRequests(login) {
      const base = "is:pr is:open archived:false sort:updated-desc";
      const [authored, reviewRequested, assigned, reviewed] = await Promise.all([
        search(`${base} author:${login}`),
        // Also matches requests to a team the person is in.
        search(`${base} review-requested:${login}`),
        search(`${base} assignee:${login}`),
        search(`${base} reviewed-by:${login} -author:${login}`),
      ]);
      return { authored, reviewRequested, assigned, reviewed };
    },

    async repository(owner, name) {
      const data = await graphql<{
        repository: { id: string; name: string; owner: { login: string } } | null;
      }>(q.REPOSITORY, { owner, name }).catch((error: unknown) => {
        throw orNotFound(error, repositoryNotFound(owner, name));
      });
      if (!data.repository) throw repositoryNotFound(owner, name);
      return {
        nodeId: data.repository.id,
        owner: data.repository.owner.login,
        name: data.repository.name,
      };
    },

    async openPullRequests(owner, name) {
      const data = await graphql<{
        repository: { pullRequests: q.Connection<{ id: string }> | null } | null;
      }>(q.OPEN_PULL_REQUESTS, { owner, name }).catch((error: unknown) => {
        throw orNotFound(error, repositoryNotFound(owner, name));
      });
      if (!data.repository) throw repositoryNotFound(owner, name);
      return present(data.repository.pullRequests?.nodes).map((node) => node.id);
    },

    async snapshots(nodeIds) {
      const batches: string[][] = [];
      for (let i = 0; i < nodeIds.length; i += ROWS_PER_REQUEST) {
        batches.push(nodeIds.slice(i, i + ROWS_PER_REQUEST));
      }
      // Three at a time: quick enough, and well below GitHub's limit on parallel requests.
      const out: PullRequestSnapshot[][] = [];
      const skipped: GitHubError[] = [];
      let next = 0;
      const worker = async () => {
        for (let i = next++; i < batches.length; i = next++) {
          out[i] = await rows(batches[i] ?? [], skipped);
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      const found = out.flat();
      // Nothing could be read: that is a problem of GitHub, not of single pull requests.
      if (found.length === 0 && skipped[0]) throw skipped[0];
      return found;
    },

    async fileText(owner, name, sha, path) {
      const missing = new GitHubError("not-found", `GitHub has no file ${path} at that commit.`);
      const response = await octokit
        .request("GET /repos/{owner}/{repo}/contents/{path}", {
          owner,
          repo: name,
          path,
          ref: sha,
          mediaType: { format: "raw" },
        })
        .catch((error: unknown) => {
          throw orNotFound(error, missing);
        });
      // With the raw format the body is the file itself, which Octokit's types do not say.
      const data = response.data as unknown;
      if (typeof data === "string") return data;
      if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
      // A folder, which GitHub lists instead.
      throw missing;
    },

    async pullRequest(owner, name, number) {
      const data = await graphql<{
        repository: { pullRequest: q.GqlPullRequestDetail | null } | null;
      }>(q.DETAIL, { owner, name, number }).catch((error: unknown) => {
        throw orNotFound(error, notFound(owner, name, number));
      });
      const pr = data.repository?.pullRequest;
      if (!pr) throw notFound(owner, name, number);

      const [snap, commits, comments, reviews, threads, files] = await Promise.all([
        snapshot(pr),
        all(pr, "allCommits", pr.allCommits),
        all(pr, "comments", pr.comments),
        all(pr, "reviews", pr.reviews),
        all(pr, "threads", pr.threads),
        all(pr, "files", pr.files),
      ]);
      const complete = await Promise.all(
        threads.map(async (thread) => ({
          ...thread,
          comments: {
            ...thread.comments,
            nodes: await rest(thread.comments, async (after) => {
              const page = await graphql<{
                node: { page: q.Connection<q.GqlThreadComment> } | null;
              }>(q.THREAD_COMMENTS_PAGE, { id: thread.id, after });
              return page.node?.page;
            }),
          },
        })),
      );

      return {
        snapshot: snap,
        createdAt: pr.createdAt,
        body: pr.body,
        baseSha: pr.baseRefOid,
        additions: pr.additions,
        deletions: pr.deletions,
        changedFiles: pr.changedFiles,
        commits: commits.map(toCommit),
        comments: toComments(comments, reviews),
        threads: complete.map(toThread).filter((thread) => thread !== null),
        viewedFiles: files
          .filter((file) => file.viewerViewedState === "VIEWED")
          .map((file) => file.path),
        pendingReview: present(pr.pendingReview?.nodes)[0] ?? null,
        withheld: pr.allCommits === null ? ["commits"] : [],
      };
    },

    async setFileViewed(pullRequestId, path, viewed) {
      const data = await graphql<{
        result: { pullRequest: { id: string } | null } | null;
      }>(viewed ? q.MARK_FILE_VIEWED : q.UNMARK_FILE_VIEWED, { pullRequestId, path }).catch(
        (error: unknown) => {
          throw viewedRefusal(error, tokenKind);
        },
      );
      if (!data.result?.pullRequest) {
        throw new GitHubError("unavailable", "GitHub did not say whether the file is viewed.");
      }
    },

    async addThread(pr, place, body) {
      const at =
        place.line === null
          ? { subject_type: "file" as const }
          : {
              line: place.line,
              side: place.side,
              ...(place.startLine !== null &&
                place.startLine !== place.line && {
                  start_line: place.startLine,
                  start_side: place.side,
                }),
            };
      const response = await refused(
        octokit.request("POST /repos/{owner}/{repo}/pulls/{pull_number}/comments", {
          owner: pr.owner,
          repo: pr.name,
          pull_number: pr.number,
          commit_id: pr.headSha,
          path: place.path,
          body,
          ...at,
        }),
      );
      return response.data.node_id;
    },

    async replyToThread(threadId, body) {
      // GitHub replies to a comment of the thread, named by its number.
      const data = await write<{
        node: {
          comments: { nodes: ({ databaseId: number | null } | null)[] | null } | null;
          pullRequest: { number: number; repository: { name: string; owner: { login: string } } };
        } | null;
      }>(q.THREAD_FOR_REPLY, { id: threadId });
      const thread = data.node;
      const first = present(thread?.comments?.nodes)[0]?.databaseId;
      if (!thread || !first)
        throw new GitHubError("not-found", "GitHub has no such thread any more.");
      const { pullRequest } = thread;
      await refused(
        octokit.request(
          "POST /repos/{owner}/{repo}/pulls/{pull_number}/comments/{comment_id}/replies",
          {
            owner: pullRequest.repository.owner.login,
            repo: pullRequest.repository.name,
            pull_number: pullRequest.number,
            comment_id: first,
            body,
          },
        ),
      );
    },

    async setThreadResolved(threadId, resolved) {
      const data = await write<{ result: { thread: { isResolved: boolean } | null } | null }>(
        resolved ? q.RESOLVE_THREAD : q.UNRESOLVE_THREAD,
        { threadId },
      );
      if (data.result?.thread?.isResolved !== resolved) {
        throw new GitHubError("unavailable", "GitHub did not say whether the thread is resolved.");
      }
    },

    async addComment(pullRequestId, body) {
      const data = await write<{ result: { commentEdge: unknown } | null }>(q.ADD_COMMENT, {
        subjectId: pullRequestId,
        body,
      });
      if (!data.result?.commentEdge) {
        throw new GitHubError("unavailable", "GitHub did not say whether it took the comment.");
      }
    },

    async submitReview(pullRequestId, review) {
      const data = await write<{ result: { pullRequestReview: { state: string } | null } | null }>(
        q.SUBMIT_REVIEW,
        {
          pullRequestId,
          commitOID: review.commitOid,
          event: review.event,
          body: review.body,
          threads: review.threads.map((thread) => ({
            path: thread.path,
            line: thread.line,
            side: thread.side,
            ...(thread.startLine !== null && {
              startLine: thread.startLine,
              startSide: thread.side,
            }),
            body: thread.body,
          })),
        },
      );
      const state = data.result?.pullRequestReview?.state;
      // Anything but a submitted review would be left on GitHub, unseen.
      if (!state || state === "PENDING") {
        throw new GitHubError("unavailable", "GitHub did not say whether it took the review.");
      }
    },

    async diff(owner, name, number) {
      // The diff does not say which commit it is of, so ask before and after.
      let before = await heads(owner, name, number);
      for (let attempt = 0; attempt < 3; attempt++) {
        const result = await diffText(owner, name, number);
        const after = await heads(owner, name, number);
        if (after.headRefOid === before.headRefOid && after.baseRefOid === before.baseRefOid) {
          return { ...result, headSha: after.headRefOid, baseSha: after.baseRefOid };
        }
        before = after;
      }
      throw new GitHubError(
        "unavailable",
        "The pull request keeps changing while its diff is read.",
      );
    },
  };
}

function noop(): void {
  // Nothing to do.
}

/** GitHub's "not found" in Sift's words; any other problem as it is. */
function orNotFound(error: unknown, replacement: GitHubError): GitHubError {
  const problem = toGitHubError(error);
  return problem.kind === "not-found" ? replacement : problem;
}

/** What a person needs to know when GitHub refuses to change a file's viewed mark. */
function viewedRefusal(error: unknown, tokenKind: TokenKind = "personal"): GitHubError {
  const problem = toGitHubError(error);
  if (problem.kind !== "forbidden") return problem;
  return new GitHubError("forbidden", refusal("mark files as viewed", tokenKind), {
    status: problem.status,
  });
}

/** Why GitHub refused a write, and what to change, for the kind of token. */
function refusal(what: string, tokenKind: TokenKind): string {
  return tokenKind === "app"
    ? `GitHub did not let Sift ${what} for you. Sift's GitHub App needs the permission Pull requests: read and write on this repository: whoever installed the App can grant it in the App's settings on GitHub.`
    : `GitHub did not let your token ${what}. A classic token needs the repo scope ` +
        "(public_repo is enough for public repositories; with gh, run `gh auth refresh -s repo`); " +
        "a fine-grained token needs Pull requests: read and write on this repository.";
}

/** What a person needs to know when GitHub refuses a comment or a review. */
export function writeRefusal(error: unknown, tokenKind: TokenKind = "personal"): GitHubError {
  const problem = toGitHubError(error);
  const { status } = problem;
  // GitHub's reason of a refused REST request is in the error's own message.
  const said = error instanceof RequestError ? restReason(error) : null;
  const message = said ?? problem.message;
  if (problem.kind === "forbidden") {
    return new GitHubError("forbidden", refusal("comment or review", tokenKind), { status });
  }
  // GitHub says these in its own words only; it gives them no error type of their own.
  if (/pending review/i.test(message)) return writeProblem("pending-review", { status });
  if (/own pull request/i.test(message)) return writeProblem("own-pull-request", { status });
  if (
    /could not be resolved|part of the (pull request|diff)|diff hunk|line must|is outside|invalid line/i.test(
      message,
    )
  ) {
    return writeProblem("line-not-in-diff", { status, said: message });
  }
  if (said !== null && status === 422) {
    return new GitHubError("unavailable", `GitHub refused it: ${said}`, { status });
  }
  return problem;
}

/** A refusal that only writes meet, in Sift's words. */
export function writeProblem(
  kind: "pending-review" | "own-pull-request" | "line-not-in-diff",
  { status = null, said = null }: { status?: number | null; said?: string | null } = {},
): GitHubError {
  const messages = {
    "pending-review":
      "You have a review on GitHub that is not submitted yet, and GitHub allows one. Submit or " +
      "discard it on GitHub first.",
    "own-pull-request":
      "GitHub does not let you approve or request changes on your own pull request.",
    "line-not-in-diff":
      "These lines are not part of the pull request's diff any more. Reload the page to see the " +
      "current diff." +
      (said ? ` (GitHub: ${said})` : ""),
  };
  return new GitHubError(kind, messages[kind], { status });
}

/** The reasons a refused REST request gives, without the link to GitHub's documentation. */
function restReason(error: RequestError): string | null {
  const data = error.response?.data as
    { message?: unknown; errors?: ({ message?: unknown } | string)[] } | undefined;
  const reasons = (data?.errors ?? [])
    .map((one) => (typeof one === "string" ? one : one.message))
    .filter((one): one is string => typeof one === "string");
  if (reasons.length > 0) return reasons.join("; ");
  return typeof data?.message === "string" ? data.message : null;
}

function repositoryNotFound(owner: string, name: string): GitHubError {
  return new GitHubError(
    "not-found",
    `GitHub has no repository ${owner}/${name}, or your token may not see it.`,
  );
}

function notFound(owner: string, name: string, number: number): GitHubError {
  return new GitHubError(
    "not-found",
    `GitHub has no pull request ${owner}/${name}#${number}, or your token may not see it.`,
  );
}
