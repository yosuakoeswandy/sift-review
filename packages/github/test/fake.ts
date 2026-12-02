// A stand-in for GitHub's API: answers requests from a function.

export interface FakeRequest {
  path: string;
  accept: string;
  authorization: string;
  /** Name of the GraphQL operation; null for REST. */
  operation: string | null;
  query: string;
  variables: Record<string, unknown>;
}

export interface FakeAnswer {
  status?: number;
  headers?: Record<string, string>;
  /** An object is sent as JSON, a string as text. */
  body: unknown;
}

export function fakeFetch(answer: (request: FakeRequest) => FakeAnswer) {
  const requests: FakeRequest[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    const headers = new Headers(init?.headers);
    const sent =
      typeof init?.body === "string" && url.pathname === "/graphql"
        ? (JSON.parse(init.body) as { query: string; variables?: Record<string, unknown> })
        : null;
    const request: FakeRequest = {
      path: url.pathname + url.search,
      accept: headers.get("accept") ?? "",
      authorization: headers.get("authorization") ?? "",
      operation: sent ? (/(?:query|mutation) (\w+)/.exec(sent.query)?.[1] ?? "") : null,
      query: sent?.query ?? "",
      variables: sent?.variables ?? {},
    };
    requests.push(request);
    const { status = 200, headers: extra = {}, body } = answer(request);
    const text = typeof body === "string";
    return Promise.resolve(
      new Response(text ? body : JSON.stringify(body), {
        status,
        headers: {
          "content-type": text ? "text/plain; charset=utf-8" : "application/json; charset=utf-8",
          ...extra,
        },
      }),
    );
  };
  return { fetch, requests };
}

export const actor = (login: string) => ({
  __typename: "User",
  login,
  avatarUrl: `https://avatars.example/${login}`,
});

export const page = <T>(nodes: T[], next: string | null = null) => ({
  pageInfo: { hasNextPage: next !== null, endCursor: next },
  nodes,
});

/** A pull request as the inbox query returns it. */
export function gqlRow(over: Record<string, unknown> = {}) {
  return {
    __typename: "PullRequest",
    id: "PR_1",
    number: 88,
    title: "Free shipping over $50",
    url: "https://github.com/acme/shop/pull/88",
    state: "OPEN",
    isDraft: false,
    updatedAt: "2026-11-24T15:52:00Z",
    headRefName: "feature/free-shipping",
    headRefOid: "head1",
    baseRefName: "main",
    mergeable: "MERGEABLE",
    repository: { id: "R_1", name: "shop", owner: { login: "acme" } },
    author: actor("mira-k"),
    labels: page([{ name: "feature", color: "1d76db" }]),
    assignees: page([]),
    reviewRequests: page([]),
    latestOpinionatedReviews: page([]),
    reviewThreads: page([]),
    pendingReviews: { totalCount: 0 },
    commits: page([]),
    ...over,
  };
}

export const checkRun = (name: string, over: Record<string, unknown> = {}) => ({
  __typename: "CheckRun" as const,
  name,
  status: "COMPLETED",
  conclusion: "SUCCESS" as string | null,
  startedAt: "2026-11-24T15:00:00Z" as string | null,
  completedAt: "2026-11-24T15:01:30Z" as string | null,
  detailsUrl: "https://ci.example/1" as string | null,
  checkSuite: {
    app: { slug: "github-actions" },
    workflowRun: { event: "pull_request", workflow: { name: "CI" } },
  },
  ...over,
});

export const rollup = (contexts: unknown) =>
  page([{ commit: { statusCheckRollup: { contexts } } }]);
