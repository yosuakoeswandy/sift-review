// GraphQL documents and the shapes they return. GitHub may leave out any part
// the token may not read, so most fields can be null.

export interface Connection<T> {
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes: (T | null)[] | null;
}

export interface GqlActor {
  __typename: string;
  login: string;
  avatarUrl: string;
}

export interface GqlCheckRun {
  __typename: "CheckRun";
  name: string;
  status: string;
  conclusion: string | null;
  startedAt: string | null;
  completedAt: string | null;
  detailsUrl: string | null;
  checkSuite: {
    app: { slug: string } | null;
    workflowRun: { event: string; workflow: { name: string } } | null;
  } | null;
}

export interface GqlStatusContext {
  __typename: "StatusContext";
  context: string;
  state: string;
  targetUrl: string | null;
  createdAt: string;
}

export type GqlCheck = GqlCheckRun | GqlStatusContext;

export interface GqlReviewer {
  __typename: "User" | "Bot" | "Mannequin" | "Team" | "EnterpriseTeam";
  login?: string;
  avatarUrl?: string | null;
  combinedSlug?: string;
}

export interface GqlThreadCount {
  isResolved: boolean;
  /** Only asked for when the viewer has an unsubmitted review. */
  comments?: { nodes: ({ state: string } | null)[] | null };
}

export interface GqlReview {
  id: string;
  state: string;
  author: GqlActor | null;
  body: string;
  url: string;
  submittedAt: string | null;
}

export interface GqlPullRequestRow {
  __typename: string;
  id: string;
  number: number;
  title: string;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  updatedAt: string;
  headRefName: string;
  headRefOid: string;
  baseRefName: string;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  repository: { id: string; name: string; owner: { login: string } };
  author: GqlActor | null;
  labels: { nodes: ({ name: string; color: string } | null)[] | null } | null;
  assignees: { nodes: (GqlActor | null)[] | null } | null;
  reviewRequests: {
    nodes: ({ requestedReviewer: GqlReviewer | null } | null)[] | null;
  } | null;
  latestOpinionatedReviews: {
    nodes: ({ state: string; author: GqlActor | null } | null)[] | null;
  } | null;
  reviewThreads: Connection<GqlThreadCount> | null;
  /** The viewer's own unsubmitted review; nobody else's is visible. */
  pendingReviews: { totalCount: number } | null;
  commits: {
    nodes:
      | ({
          commit: {
            statusCheckRollup: { contexts: Connection<GqlCheck> | null } | null;
          };
        } | null)[]
      | null;
  } | null;
}

export interface GqlComment {
  id: string;
  author: GqlActor | null;
  body: string;
  createdAt: string;
  url: string;
}

export interface GqlThreadComment extends GqlComment {
  state: string;
}

export interface GqlThread {
  id: string;
  path: string;
  diffSide: "LEFT" | "RIGHT";
  line: number | null;
  startLine: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  comments: Connection<GqlThreadComment>;
}

export interface GqlCommitNode {
  commit: {
    oid: string;
    messageHeadline: string;
    authoredDate: string;
    author: { name: string | null; avatarUrl: string; user: GqlActor | null } | null;
  };
}

export interface GqlViewedFile {
  path: string;
  viewerViewedState: "VIEWED" | "UNVIEWED" | "DISMISSED";
}

export interface GqlPullRequestDetail extends GqlPullRequestRow {
  body: string;
  createdAt: string;
  baseRefOid: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  allCommits: Connection<GqlCommitNode> | null;
  comments: Connection<GqlComment> | null;
  reviews: Connection<GqlReview> | null;
  threads: Connection<GqlThread> | null;
  files: Connection<GqlViewedFile> | null;
  /** The viewer's own unsubmitted review. */
  pendingReview: { nodes: ({ url: string } | null)[] | null } | null;
}

const PAGE = "pageInfo { hasNextPage endCursor }";
const ACTOR = "__typename login avatarUrl(size: 48)";

const CHECK_FIELDS = `
  __typename
  ... on CheckRun {
    name status conclusion startedAt completedAt detailsUrl
    checkSuite { app { slug } workflowRun { event workflow { name } } }
  }
  ... on StatusContext { context state targetUrl createdAt }`;

// GitHub charges a query by its nested lists, so comments of threads are left
// out of the inbox query: they made it ten times as expensive.
const THREAD_COUNT_FIELDS = "isResolved";
const THREAD_STATE_FIELDS = "isResolved comments(first: 1) { nodes { state } }";
const COMMENT_FIELDS = `id author { ${ACTOR} } body createdAt url`;
const REVIEW_FIELDS = `id state author { ${ACTOR} } body url submittedAt`;
const THREAD_FIELDS = `
  id path diffSide line startLine isResolved isOutdated
  comments(first: 50) { ${PAGE} nodes { ${COMMENT_FIELDS} state } }`;
const COMMIT_FIELDS = `
  commit { oid messageHeadline authoredDate author { name avatarUrl(size: 48) user { ${ACTOR} } } }`;
const FILE_FIELDS = "path viewerViewedState";

const ROW_FIELDS = `
  __typename id number title url state isDraft updatedAt headRefName headRefOid baseRefName mergeable
  repository { id name owner { login } }
  author { ${ACTOR} }
  labels(first: 20) { nodes { name color } }
  assignees(first: 10) { nodes { __typename login avatarUrl(size: 48) } }
  reviewRequests(first: 20) {
    nodes {
      requestedReviewer {
        __typename
        ... on User { login avatarUrl(size: 48) }
        ... on Bot { login avatarUrl(size: 48) }
        ... on Mannequin { login avatarUrl(size: 48) }
        ... on Team { combinedSlug avatarUrl(size: 48) }
      }
    }
  }
  latestOpinionatedReviews(first: 50) { nodes { state author { ${ACTOR} } } }
  reviewThreads(first: 50) { ${PAGE} nodes { ${THREAD_COUNT_FIELDS} } }
  pendingReviews: reviews(states: PENDING, first: 1) { totalCount }
  commits(last: 1) {
    nodes {
      commit { statusCheckRollup { contexts(first: 50) { ${PAGE} nodes { ${CHECK_FIELDS} } } } }
    }
  }`;

export const VIEWER = `query Viewer { viewer { ${ACTOR} } }`;

export const SEARCH = `query Search($q: String!, $after: String) {
  search(type: ISSUE, query: $q, first: 100, after: $after) {
    ${PAGE}
    nodes { ... on PullRequest { id } }
  }
}`;

export const REPOSITORY = `query Repository($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { id name owner { login } }
}`;

export const OPEN_PULL_REQUESTS = `query OpenPullRequests($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(states: OPEN, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) {
      ${PAGE}
      nodes { id }
    }
  }
}`;

export const ROWS = `query Rows($ids: [ID!]!) {
  nodes(ids: $ids) { __typename ... on PullRequest { ${ROW_FIELDS} } }
}`;

export const DETAIL = `query Detail($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) {
      ${ROW_FIELDS}
      body createdAt baseRefOid additions deletions changedFiles
      allCommits: commits(first: 100) { ${PAGE} nodes { ${COMMIT_FIELDS} } }
      comments(first: 100) { ${PAGE} nodes { ${COMMENT_FIELDS} } }
      reviews(first: 100) { ${PAGE} nodes { ${REVIEW_FIELDS} } }
      threads: reviewThreads(first: 50) { ${PAGE} nodes { ${THREAD_FIELDS} } }
      files(first: 100) { ${PAGE} nodes { ${FILE_FIELDS} } }
      pendingReview: reviews(states: PENDING, first: 1) { nodes { url } }
    }
  }
}`;

export const HEAD = `query Head($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    pullRequest(number: $number) { headRefOid baseRefOid }
  }
}`;

/** The lists of a pull request that can be longer than one page. */
const PAGED = {
  allCommits: { field: "commits", fields: COMMIT_FIELDS, first: 100 },
  comments: { field: "comments", fields: COMMENT_FIELDS, first: 100 },
  reviews: { field: "reviews", fields: REVIEW_FIELDS, first: 100 },
  threads: { field: "reviewThreads", fields: THREAD_FIELDS, first: 50 },
  threadCounts: { field: "reviewThreads", fields: THREAD_COUNT_FIELDS, first: 100 },
  threadStates: { field: "reviewThreads", fields: THREAD_STATE_FIELDS, first: 100 },
  files: { field: "files", fields: FILE_FIELDS, first: 100 },
} as const;

export type PagedList = keyof typeof PAGED;

/** The next page of one list of a pull request, as `node.page`. */
export function pageQuery(list: PagedList): string {
  const { field, fields, first } = PAGED[list];
  return `query Page($id: ID!, $after: String) {
  node(id: $id) {
    ... on PullRequest { page: ${field}(first: ${first}, after: $after) { ${PAGE} nodes { ${fields} } } }
  }
}`;
}

export const CHECKS_PAGE = `query ChecksPage($id: ID!, $after: String) {
  node(id: $id) {
    ... on PullRequest {
      commits(last: 1) {
        nodes {
          commit {
            statusCheckRollup { contexts(first: 100, after: $after) { ${PAGE} nodes { ${CHECK_FIELDS} } } }
          }
        }
      }
    }
  }
}`;

export const THREAD_COMMENTS_PAGE = `query ThreadCommentsPage($id: ID!, $after: String) {
  node(id: $id) {
    ... on PullRequestReviewThread {
      page: comments(first: 100, after: $after) { ${PAGE} nodes { ${COMMENT_FIELDS} state } }
    }
  }
}`;

/** GitHub's own "Viewed" mark of a file, for the token's user. */
export const MARK_FILE_VIEWED = `
  mutation MarkFileViewed($pullRequestId: ID!, $path: String!) {
    result: markFileAsViewed(input: { pullRequestId: $pullRequestId, path: $path }) {
      pullRequest { id }
    }
  }
`;

export const UNMARK_FILE_VIEWED = `
  mutation UnmarkFileViewed($pullRequestId: ID!, $path: String!) {
    result: unmarkFileAsViewed(input: { pullRequestId: $pullRequestId, path: $path }) {
      pullRequest { id }
    }
  }
`;

// Writes of comments and reviews. Each was checked against GitHub's schema.

/**
 * A thread sent at once, on lines or on a file as a whole. Without a review
 * id GitHub submits it as a review of its own, with this one comment.
 */
export const ADD_THREAD = `
  mutation AddThread(
    $pullRequestId: ID!
    $path: String!
    $body: String!
    $subjectType: PullRequestReviewThreadSubjectType!
    $line: Int
    $side: DiffSide
    $startLine: Int
    $startSide: DiffSide
  ) {
    result: addPullRequestReviewThread(
      input: {
        pullRequestId: $pullRequestId
        path: $path
        body: $body
        subjectType: $subjectType
        line: $line
        side: $side
        startLine: $startLine
        startSide: $startSide
      }
    ) {
      thread { id }
    }
  }
`;

export const REPLY = `
  mutation Reply($threadId: ID!, $body: String!) {
    result: addPullRequestReviewThreadReply(
      input: { pullRequestReviewThreadId: $threadId, body: $body }
    ) {
      comment { id }
    }
  }
`;

export const RESOLVE_THREAD = `
  mutation ResolveThread($threadId: ID!) {
    result: resolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } }
  }
`;

export const UNRESOLVE_THREAD = `
  mutation UnresolveThread($threadId: ID!) {
    result: unresolveReviewThread(input: { threadId: $threadId }) { thread { id isResolved } }
  }
`;

export const ADD_COMMENT = `
  mutation AddComment($subjectId: ID!, $body: String!) {
    result: addComment(input: { subjectId: $subjectId, body: $body }) { commentEdge { node { id } } }
  }
`;

/** A review with its verdict, its text and all its threads, created and submitted at once. */
export const SUBMIT_REVIEW = `
  mutation SubmitReview(
    $pullRequestId: ID!
    $commitOID: GitObjectID!
    $event: PullRequestReviewEvent!
    $body: String
    $threads: [DraftPullRequestReviewThread!]!
  ) {
    result: addPullRequestReview(
      input: {
        pullRequestId: $pullRequestId
        commitOID: $commitOID
        event: $event
        body: $body
        threads: $threads
      }
    ) {
      pullRequestReview { id state }
    }
  }
`;
