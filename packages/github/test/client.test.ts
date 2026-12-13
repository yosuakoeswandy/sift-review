import { describe, expect, it } from "vitest";
import { createGitHubClient, GitHubError, toCheckSummary } from "../src/index.ts";
import {
  actor,
  checkRun,
  fakeFetch,
  gqlRow,
  page,
  rollup,
  type FakeAnswer,
  type FakeRequest,
} from "./fake.ts";

function client(answer: (request: FakeRequest) => FakeAnswer) {
  const { fetch, requests } = fakeFetch(answer);
  return { client: createGitHubClient("secret-token", { fetch }), requests };
}

const data = (body: unknown): FakeAnswer => ({ body: { data: body } });

async function failure(work: Promise<unknown>): Promise<GitHubError> {
  const error = await work.then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(GitHubError);
  return error as GitHubError;
}

describe("the viewer", () => {
  it("is the token's user", async () => {
    const { client: github, requests } = client(() => data({ viewer: actor("dnovak") }));
    expect(await github.viewer()).toEqual({
      login: "dnovak",
      avatarUrl: "https://avatars.example/dnovak",
    });
    expect(requests[0]?.authorization).toBe("token secret-token");
  });
});

describe("finding pull requests", () => {
  it("searches by every way of being involved and reads all pages", async () => {
    const { client: github } = client(({ variables }) => {
      const q = String(variables.q);
      expect(q).toContain("is:pr is:open archived:false");
      if (q.includes(" author:dnovak")) {
        return data({
          search: variables.after === null ? page([{ id: "a1" }], "c") : page([{ id: "a2" }]),
        });
      }
      // A result the token may not read comes back as null.
      if (q.includes("review-requested:dnovak")) return data({ search: page([null, { id: "r" }]) });
      if (q.includes("reviewed-by:dnovak -author:dnovak")) {
        return data({ search: page([{ id: "rev" }]) });
      }
      return data({ search: page([]) });
    });
    expect(await github.involvedPullRequests("dnovak")).toEqual({
      authored: ["a1", "a2"],
      reviewRequested: ["r"],
      assigned: [],
      reviewed: ["rev"],
    });
  });

  it("reads at most 300 per search", async () => {
    const { client: github, requests } = client(() =>
      data({
        search: page(
          Array.from({ length: 100 }, (_, i) => ({ id: `${i}` })),
          "more",
        ),
      }),
    );
    expect((await github.involvedPullRequests("dnovak")).assigned).toHaveLength(300);
    expect(requests).toHaveLength(12);
  });

  it("lists a repository's open pull requests, and says when there is no such repository", async () => {
    const { client: github } = client(({ variables }) =>
      variables.name === "shop"
        ? data({ repository: { pullRequests: page([{ id: "PR_1" }]) } })
        : {
            body: {
              data: { repository: null },
              errors: [{ type: "NOT_FOUND", path: ["repository"], message: "Could not resolve" }],
            },
          },
    );
    expect(await github.openPullRequests("acme", "shop")).toEqual(["PR_1"]);
    for (const work of [github.openPullRequests("acme", "x"), github.repository("acme", "x")]) {
      expect(await failure(work)).toMatchObject({
        kind: "not-found",
        message: "GitHub has no repository acme/x, or your token may not see it.",
      });
    }
  });
});

describe("inbox fields", () => {
  it("maps a pull request", async () => {
    const { client: github } = client(() =>
      data({
        nodes: [
          gqlRow({
            mergeable: "CONFLICTING",
            author: null,
            assignees: page([actor("dnovak")]),
            reviewRequests: page([
              { requestedReviewer: actor("tomasz-w") },
              {
                requestedReviewer: {
                  __typename: "Team",
                  combinedSlug: "acme/web",
                  avatarUrl: null,
                },
              },
              // A team the token may not see.
              { requestedReviewer: null },
            ]),
            latestOpinionatedReviews: page([
              { state: "APPROVED", author: actor("dnovak") },
              { state: "CHANGES_REQUESTED", author: null },
              { state: "DISMISSED", author: actor("x") },
            ]),
            reviewThreads: page([{ isResolved: false }, { isResolved: true }]),
            commits: rollup(page([checkRun("test")])),
          }),
        ],
      }),
    );
    const [snapshot] = await github.snapshots(["PR_1"]);
    expect(snapshot).toMatchObject({
      nodeId: "PR_1",
      repo: { nodeId: "R_1", owner: "acme", name: "shop" },
      number: 88,
      state: "open",
      author: { login: "ghost", avatarUrl: null },
      mergeable: "conflicting",
      labels: [{ name: "feature", color: "1d76db" }],
      unresolvedThreads: 1,
      checks: { total: 1, passed: 1 },
    });
    expect(snapshot?.assignees.map((u) => u.login)).toEqual(["dnovak"]);
    expect(snapshot?.reviews.approvedBy.map((u) => u.login)).toEqual(["dnovak"]);
    expect(snapshot?.reviews.changesRequestedBy.map((u) => u.login)).toEqual(["ghost"]);
    expect(snapshot?.reviews.requestedReviewers.map((u) => u.login)).toEqual([
      "tomasz-w",
      "acme/web",
    ]);
  });

  it("copes with everything the token may not read", async () => {
    const { client: github } = client(() => ({
      body: {
        data: {
          nodes: [
            null,
            gqlRow({
              labels: null,
              assignees: null,
              reviewRequests: null,
              latestOpinionatedReviews: null,
              reviewThreads: null,
              commits: page([{ commit: { statusCheckRollup: null } }]),
            }),
            { __typename: "Issue" },
          ],
        },
        errors: [{ type: "FORBIDDEN", message: "Resource not accessible" }],
      },
    }));
    const snapshots = await github.snapshots(["gone", "PR_1", "I_1"]);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toMatchObject({ labels: [], checks: { total: 0, items: [] } });
  });

  it("reads checks and threads past their first page", async () => {
    const { client: github } = client(({ operation, variables }) => {
      if (operation === "Rows") {
        return data({
          nodes: [
            gqlRow({
              commits: rollup(page([checkRun("one")], "c1")),
              reviewThreads: page([{ isResolved: false }], "t1"),
            }),
          ],
        });
      }
      if (operation === "ChecksPage") {
        expect(variables).toEqual({ id: "PR_1", after: "c1" });
        return data({ node: { commits: rollup(page([checkRun("two")])) } });
      }
      expect(variables).toEqual({ id: "PR_1", after: "t1" });
      return data({ node: { page: page([{ isResolved: false }, { isResolved: true }]) } });
    });
    const [snapshot] = await github.snapshots(["PR_1"]);
    expect(snapshot?.checks.items.map((item) => item.name)).toEqual(["CI / one", "CI / two"]);
    expect(snapshot?.unresolvedThreads).toBe(2);
  });

  it("leaves threads of the person's unsubmitted review out of the count", async () => {
    const thread = (state: string) => ({ isResolved: false, comments: page([{ state }]) });
    const { client: github } = client(({ operation, query, variables }) => {
      if (operation === "Rows") {
        const threads = page([{ isResolved: false }, { isResolved: false }], "x");
        return data({
          nodes: [gqlRow({ reviewThreads: threads, pendingReviews: { totalCount: 1 } })],
        });
      }
      expect(query).toContain("comments(first: 1)");
      return data({
        node: {
          page:
            variables.after === null
              ? page([thread("PENDING"), thread("SUBMITTED")], "s")
              : page([thread("SUBMITTED")]),
        },
      });
    });
    expect((await github.snapshots(["PR_1"]))[0]?.unresolvedThreads).toBe(2);
  });

  it("does not ask for comments of threads in batches, which is expensive", async () => {
    const { client: github, requests } = client(() => data({ nodes: [gqlRow()] }));
    await github.snapshots(["PR_1"]);
    expect(requests[0]?.query).not.toContain("comments(");
  });

  it("asks in batches, keeps their order, and asks for less when GitHub is too slow", async () => {
    const ids = Array.from({ length: 45 }, (_, i) => `PR_${i}`);
    const { client: github, requests } = client(({ variables }) => {
      const asked = variables.ids as string[];
      if (asked.length > 10) return { status: 502, body: "Bad gateway" };
      return data({ nodes: asked.map((id) => gqlRow({ id })) });
    });
    expect((await github.snapshots(ids)).map((snapshot) => snapshot.nodeId)).toEqual(ids);
    expect(Math.max(...requests.map((r) => (r.variables.ids as string[]).length))).toBe(20);
    expect(await github.snapshots([])).toEqual([]);
  });
});

describe("inbox fields when GitHub answers with errors", () => {
  const timeout = { message: "Something went wrong. This may be the result of a timeout." };
  const limits = { type: "RESOURCE_LIMITS_EXCEEDED", message: "Resource limits exceeded" };
  const failed = (...errors: unknown[]): FakeAnswer => ({ body: { data: null, errors } });

  it("does not take what is missing for absent", async () => {
    const row = gqlRow({ commits: page([{ commit: { statusCheckRollup: null } }]) });
    const { client: github } = client(() => ({
      body: { data: { nodes: [row] }, errors: [{ type: "FORBIDDEN", message: "no" }, limits] },
    }));
    expect(await failure(github.snapshots(["PR_1"]))).toMatchObject({
      kind: "unavailable",
      message: "Resource limits exceeded",
    });
  });

  it("asks for less when a query was too much, also when that comes with status 200", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `PR_${i}`);
    const { client: github } = client(({ variables }) => {
      const asked = variables.ids as string[];
      if (asked.length > 5) return failed(asked.length > 10 ? timeout : limits);
      return data({ nodes: asked.map((id) => gqlRow({ id })) });
    });
    expect((await github.snapshots(ids)).map((snapshot) => snapshot.nodeId)).toEqual(ids);
  });

  it("leaves out one that GitHub cannot describe, but reports it when none can be", async () => {
    const { client: github } = client(({ variables }) => {
      const asked = variables.ids as string[];
      if (asked.includes("heavy")) return failed(timeout);
      return data({ nodes: asked.map((id) => gqlRow({ id })) });
    });
    const snapshots = await github.snapshots(["a", "heavy", "b"]);
    expect(snapshots.map((snapshot) => snapshot.nodeId)).toEqual(["a", "b"]);
    expect(await failure(github.snapshots(["heavy"]))).toMatchObject({ kind: "unavailable" });
  });

  it("stops at a rate limit, whatever else went wrong", async () => {
    const { client: github, requests } = client(() =>
      failed({ type: "NOT_FOUND", message: "gone" }, timeout, {
        type: "RATE_LIMITED",
        message: "limit",
      }),
    );
    expect((await failure(github.snapshots(["a", "b"]))).kind).toBe("rate-limited");
    expect(requests).toHaveLength(1);
  });
});

describe("checks", () => {
  it("sorts results, counts what can pass or fail, and only links to web pages", () => {
    const at = "2026-11-24T15:00:00Z";
    const summary = toCheckSummary([
      checkRun("a"),
      checkRun("b", { conclusion: "TIMED_OUT" }),
      checkRun("c", { status: "IN_PROGRESS", conclusion: null, completedAt: null }),
      checkRun("d", { conclusion: "SKIPPED" }),
      checkRun("e", { conclusion: "NEUTRAL", checkSuite: null }),
      {
        __typename: "StatusContext",
        context: "ci/x",
        state: "ERROR",
        targetUrl: "javascript:alert(1)",
        createdAt: at,
      },
      {
        __typename: "StatusContext",
        context: "ci/y",
        state: "EXPECTED",
        targetUrl: null,
        createdAt: at,
      },
    ]);
    expect(summary).toMatchObject({ total: 5, passed: 1, failed: 2, pending: 2 });
    expect(summary.items.map((i) => [i.name, i.status, i.url, i.durationSeconds])).toEqual([
      ["CI / a", "passed", "https://ci.example/1", 90],
      ["CI / b", "failed", "https://ci.example/1", 90],
      ["CI / c", "pending", "https://ci.example/1", null],
      ["CI / d", "skipped", "https://ci.example/1", 90],
      ["ci/x", "failed", null, null],
      ["ci/y", "pending", null, null],
      ["e", "neutral", "https://ci.example/1", 90],
    ]);
  });

  it("counts only the newest attempt of a check", () => {
    const retried = [
      checkRun("test", { conclusion: "FAILURE", startedAt: "2026-11-24T15:00:00Z" }),
      checkRun("test", { conclusion: "SUCCESS", startedAt: "2026-11-24T16:00:00Z" }),
    ];
    expect(toCheckSummary(retried)).toMatchObject({ total: 1, passed: 1 });
    expect(toCheckSummary([...retried].reverse())).toMatchObject({ total: 1, passed: 1 });
    // Queued again, not started yet.
    const queued = checkRun("test", { status: "QUEUED", conclusion: null, startedAt: null });
    expect(toCheckSummary([queued, ...retried])).toMatchObject({ total: 1, pending: 1 });
    // The same name in another workflow is another check.
    const other = checkRun("test", {
      checkSuite: {
        app: { slug: "github-actions" },
        workflowRun: { event: "pull_request", workflow: { name: "Nightly" } },
      },
    });
    expect(toCheckSummary([...retried, other]).total).toBe(2);
  });
});

describe("one pull request", () => {
  const comment = (id: string, createdAt: string, over = {}) => ({
    id,
    author: actor("dnovak"),
    body: `text of ${id}`,
    createdAt,
    url: `https://github.com/${id}`,
    ...over,
  });
  const thread = (id: string, comments: unknown) => ({
    id,
    path: "src/a.ts",
    diffSide: "RIGHT",
    line: 4,
    startLine: null,
    isResolved: false,
    isOutdated: false,
    comments,
  });
  const detail = {
    ...gqlRow(),
    body: "Why",
    createdAt: "2026-11-24T15:00:00Z",
    baseRefOid: "base1",
    additions: 107,
    deletions: 7,
    changedFiles: 11,
    allCommits: page(
      [
        {
          commit: {
            oid: "c1",
            messageHeadline: "One",
            authoredDate: "2026-11-24T14:00:00Z",
            author: { name: "Mira", avatarUrl: "https://a/1", user: null },
          },
        },
      ],
      "next",
    ),
    comments: page([comment("late", "2026-11-25T00:00:00Z")]),
    reviews: page([
      {
        id: "rev",
        state: "APPROVED",
        author: actor("tomasz-w"),
        body: "Nice",
        url: "u",
        submittedAt: "2026-11-24T20:00:00Z",
      },
      { id: "empty", state: "COMMENTED", author: null, body: " ", url: "u", submittedAt: "x" },
      { id: "mine", state: "PENDING", author: null, body: "draft", url: "u", submittedAt: null },
    ]),
    threads: page([
      thread("t1", page([comment("t1c1", "2026-11-24T16:00:00Z", { state: "SUBMITTED" })], "tc")),
      thread("t2", page([comment("t2c1", "2026-11-24T16:00:00Z", { state: "PENDING" })])),
    ]),
    files: page([
      { path: "a.ts", viewerViewedState: "VIEWED" },
      { path: "b.ts", viewerViewedState: "DISMISSED" },
      { path: "c.ts", viewerViewedState: "UNVIEWED" },
    ]),
    pendingReview: page([{ url: "https://github.com/acme/shop/pull/88#pullrequestreview-9" }]),
  };

  it("is read in full, with every list to its end", async () => {
    const { client: github } = client(({ operation, query, variables }) => {
      if (operation === "Detail") return data({ repository: { pullRequest: detail } });
      if (operation === "ThreadCommentsPage") {
        expect(variables).toEqual({ id: "t1", after: "tc" });
        return data({
          node: {
            page: page([comment("t1c2", "2026-11-24T17:00:00Z", { state: "SUBMITTED" })]),
          },
        });
      }
      expect(query).toContain("page: commits(");
      const [first] = detail.allCommits.nodes;
      return data({
        node: { page: page([{ commit: { ...first?.commit, oid: "c2", author: null } }]) },
      });
    });
    const pr = await github.pullRequest("acme", "shop", 88);
    expect(pr).toMatchObject({ body: "Why", baseSha: "base1", changedFiles: 11 });
    expect(pr.commits.map((c) => [c.sha, c.author?.login])).toEqual([
      ["c1", "Mira"],
      ["c2", undefined],
    ]);
    expect(pr.comments.map((c) => [c.id, c.review])).toEqual([
      ["rev", "approved"],
      ["late", null],
    ]);
    expect(pr.threads.map((t) => [t.id, t.comments.map((c) => c.id)])).toEqual([
      ["t1", ["t1c1", "t1c2"]],
    ]);
    expect(pr.viewedFiles).toEqual(["a.ts"]);
    expect(pr.pendingReview).toEqual({
      url: "https://github.com/acme/shop/pull/88#pullrequestreview-9",
    });
  });

  it("says when there is none", async () => {
    const { client: github } = client(() => data({ repository: { pullRequest: null } }));
    expect(await failure(github.pullRequest("acme", "shop", 9))).toMatchObject({
      kind: "not-found",
      message: "GitHub has no pull request acme/shop#9, or your token may not see it.",
    });
  });
});

describe("the diff", () => {
  const head = (headRefOid: string) =>
    data({ repository: { pullRequest: { headRefOid, baseRefOid: "base1" } } });

  it("is GitHub's text, with the commit it is of", async () => {
    const { client: github, requests } = client(({ operation }) =>
      operation === "Head" ? head("h1") : { body: "diff --git a/x b/x\n" },
    );
    expect(await github.diff("acme", "shop", 88)).toEqual({
      text: "diff --git a/x b/x\n",
      omittedPaths: [],
      fromFiles: false,
      listedFiles: null,
      headSha: "h1",
      baseSha: "base1",
    });
    expect(requests[1]).toMatchObject({ path: "/repos/acme/shop/pulls/88" });
    expect(requests[1]?.accept).toContain("diff");
  });

  it("is read again when somebody pushes in between", async () => {
    const heads = ["h1", "h2", "h2"];
    const texts = ["old", "new"];
    const { client: github } = client(({ operation }) =>
      operation === "Head" ? head(heads.shift() ?? "") : { body: texts.shift() ?? "" },
    );
    expect(await github.diff("acme", "shop", 88)).toMatchObject({ text: "new", headSha: "h2" });
  });

  it("is put together from the file list when it is too large", async () => {
    const { client: github } = client(({ operation, path }) => {
      if (operation === "Head") return head("h1");
      const number = /[?&]page=(\d+)/.exec(path)?.[1];
      if (!number) return { status: 406, body: { message: "too_large" } };
      const count = number === "1" ? 100 : 3;
      return {
        body: Array.from({ length: count }, (_, i) => ({
          filename: `${number}-${i}.txt`,
          status: "added",
          additions: 1,
          deletions: 0,
          changes: 1,
          patch: "@@ -0,0 +1 @@\n+x",
        })),
      };
    });
    const diff = await github.diff("acme", "shop", 88);
    expect(diff).toMatchObject({ fromFiles: true, listedFiles: 103, omittedPaths: [] });
    expect(diff.text.match(/^diff --git /gm)).toHaveLength(103);
  });
});

describe("a file's text", () => {
  it("is read as it is at a commit, in GitHub's raw format", async () => {
    const { client: github, requests } = client(() => ({ body: "one\ntwo\n" }));
    expect(await github.fileText("acme", "shop", "h1", "src/a b/x.ts")).toBe("one\ntwo\n");
    expect(requests[0]?.path).toBe("/repos/acme/shop/contents/src%2Fa%20b%2Fx.ts?ref=h1");
    expect(requests[0]?.accept).toContain("raw");
  });

  it("is not found when the commit has no such file, or the path is a folder", async () => {
    const gone = client(() => ({ status: 404, body: { message: "Not Found" } }));
    await expect(gone.client.fileText("acme", "shop", "h1", "x.ts")).rejects.toMatchObject({
      kind: "not-found",
      message: "GitHub has no file x.ts at that commit.",
    });
    const folder = client(() => ({ body: [{ name: "x.ts" }] }));
    await expect(folder.client.fileText("acme", "shop", "h1", "src")).rejects.toMatchObject({
      kind: "not-found",
    });
  });
});

describe("a file's viewed mark", () => {
  const marked = data({ result: { pullRequest: { id: "PR_88" } } });

  it("is set and cleared with GitHub's own mutations", async () => {
    const { client: github, requests } = client(() => marked);
    await github.setFileViewed("PR_88", "src/a b.ts", true);
    await github.setFileViewed("PR_88", "src/a b.ts", false);
    expect(requests.map((r) => [r.operation, r.variables])).toEqual([
      ["MarkFileViewed", { pullRequestId: "PR_88", path: "src/a b.ts" }],
      ["UnmarkFileViewed", { pullRequestId: "PR_88", path: "src/a b.ts" }],
    ]);
    expect(requests[0]?.query).toContain("markFileAsViewed(input:");
    expect(requests[1]?.query).toContain("unmarkFileAsViewed(input:");
  });

  it("says which permission a token lacks", async () => {
    const refused = (answer: FakeAnswer) =>
      failure(client(() => answer).client.setFileViewed("PR_88", "a.ts", true));
    for (const answer of [
      {
        body: {
          data: { result: null },
          errors: [{ type: "INSUFFICIENT_SCOPES", message: "needs repo" }],
        },
      },
      { body: { data: { result: null }, errors: [{ type: "FORBIDDEN", message: "no" }] } },
      { status: 403, body: { message: "Resource not accessible by personal access token" } },
    ]) {
      const error = await refused(answer);
      expect(error.kind).toBe("forbidden");
      expect(error.message).toMatch(/repo scope.*Pull requests: read and write/s);
    }
  });

  it("fails when GitHub does not answer with the pull request", async () => {
    const { client: github } = client(() => data({ result: null }));
    expect((await failure(github.setFileViewed("PR_88", "a.ts", true))).kind).toBe("unavailable");
    const down = client(() => ({ status: 502, body: { message: "Bad gateway" } })).client;
    expect((await failure(down.setFileViewed("PR_88", "a.ts", false))).kind).toBe("unavailable");
  });
});

describe("comments and reviews", () => {
  const head = { owner: "acme", name: "shop", number: 88, headSha: "head1" };
  const created = { status: 201, body: { id: 5, node_id: "PRRC_5" } };
  /** The body of a REST request, which the fake does not keep. */
  function restClient(answer: (path: string, body: Record<string, unknown>) => FakeAnswer) {
    const bodies: Record<string, unknown>[] = [];
    const { fetch, requests } = fakeFetch((request) => answer(request.path, bodies.at(-1) ?? {}));
    const spy: typeof fetch = (input, init) => {
      if (typeof init?.body === "string")
        bodies.push(JSON.parse(init.body) as Record<string, unknown>);
      return fetch(input, init);
    };
    return { client: createGitHubClient("t", { fetch: spy }), requests, bodies };
  }

  it("sends a comment on lines, on one line and on a file over REST, at the head that was shown", async () => {
    const { client: github, requests, bodies } = restClient(() => created);
    const place = { path: "src/a.ts", side: "LEFT" as const, line: 9, startLine: 7 };
    expect(await github.addThread(head, place, "Why?")).toBe("PRRC_5");
    await github.addThread(head, { ...place, startLine: null }, "One");
    await github.addThread(head, { ...place, startLine: 9 }, "Same line");
    await github.addThread(head, { ...place, line: null, startLine: null }, "File");
    expect(requests.map((r) => r.path)).toEqual(
      Array(4).fill("/repos/acme/shop/pulls/88/comments"),
    );
    const common = { commit_id: "head1", path: "src/a.ts" };
    expect(bodies).toEqual([
      { ...common, body: "Why?", line: 9, side: "LEFT", start_line: 7, start_side: "LEFT" },
      { ...common, body: "One", line: 9, side: "LEFT" },
      { ...common, body: "Same line", line: 9, side: "LEFT" },
      { ...common, body: "File", subject_type: "file" },
    ]);
  });

  it("replies to the first comment of the thread", async () => {
    const {
      client: github,
      requests,
      bodies,
    } = restClient((path) =>
      path === "/graphql"
        ? data({
            node: {
              comments: page([{ databaseId: 41 }]),
              pullRequest: { number: 88, repository: { name: "shop", owner: { login: "acme" } } },
            },
          })
        : created,
    );
    await github.replyToThread("T_1", "Agreed");
    expect(requests[0]?.variables).toEqual({ id: "T_1" });
    expect(requests[1]?.path).toBe("/repos/acme/shop/pulls/88/comments/41/replies");
    expect(bodies.at(-1)).toEqual({ body: "Agreed" });

    const gone = client(() => data({ node: null })).client;
    expect((await failure(gone.replyToThread("T_1", "x"))).kind).toBe("not-found");
  });

  it("resolves and unresolves a thread, and checks that GitHub did", async () => {
    const { client: github, requests } = client(({ operation }) =>
      data({ result: { thread: { id: "T_1", isResolved: operation === "ResolveThread" } } }),
    );
    await github.setThreadResolved("T_1", true);
    await github.setThreadResolved("T_1", false);
    expect(requests.map((r) => [r.operation, r.variables])).toEqual([
      ["ResolveThread", { threadId: "T_1" }],
      ["UnresolveThread", { threadId: "T_1" }],
    ]);
    const stuck = client(() => data({ result: { thread: { id: "T_1", isResolved: false } } }));
    expect((await failure(stuck.client.setThreadResolved("T_1", true))).kind).toBe("unavailable");
  });

  it("comments on the pull request as a whole", async () => {
    const { client: github, requests } = client(() =>
      data({ result: { commentEdge: { node: { id: "IC_1" } } } }),
    );
    await github.addComment("PR_88", "Thanks");
    expect(requests[0]?.operation).toBe("AddComment");
    expect(requests[0]?.variables).toEqual({ subjectId: "PR_88", body: "Thanks" });
  });

  it("submits a review with its verdict and comments in one request", async () => {
    const { client: github, requests } = client(() =>
      data({ result: { pullRequestReview: { id: "R_1", state: "APPROVED" } } }),
    );
    await github.submitReview("PR_88", {
      commitOid: "head1",
      event: "APPROVE",
      body: "Looks right",
      threads: [
        { path: "a.ts", side: "RIGHT", line: 4, startLine: 2, body: "Range" },
        { path: "b.ts", side: "LEFT", line: 7, startLine: null, body: "Removed" },
      ],
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]?.operation).toBe("SubmitReview");
    expect(requests[0]?.query).toContain("addPullRequestReview(");
    expect(requests[0]?.variables).toEqual({
      pullRequestId: "PR_88",
      commitOID: "head1",
      event: "APPROVE",
      body: "Looks right",
      threads: [
        { path: "a.ts", line: 4, side: "RIGHT", startLine: 2, startSide: "RIGHT", body: "Range" },
        { path: "b.ts", line: 7, side: "LEFT", body: "Removed" },
      ],
    });
  });

  it("fails when GitHub keeps the review pending or does not say", async () => {
    for (const result of [{ pullRequestReview: { state: "PENDING" } }, null]) {
      const { client: github } = client(() => data({ result }));
      const review = { commitOid: "h", event: "COMMENT" as const, body: "x", threads: [] };
      expect((await failure(github.submitReview("PR_88", review))).kind).toBe("unavailable");
    }
  });

  // GitHub's own words, as it answered on a real pull request.
  const unprocessable = (message: string): FakeAnswer => ({
    body: { data: { result: null }, errors: [{ type: "UNPROCESSABLE", message }] },
  });
  const restRefusal = (message: string): FakeAnswer => ({
    status: 422,
    body: {
      message: "Validation Failed",
      errors: [{ resource: "PullRequestReview", code: "custom", field: "user_id", message }],
      documentation_url: "https://docs.github.com/rest",
    },
  });
  const review = { commitOid: "h", event: "APPROVE" as const, body: "", threads: [] };

  it("says what the refusals that writes add mean", async () => {
    const own = await failure(
      client(() => unprocessable("Can not approve your own pull request")).client.submitReview(
        "PR_88",
        review,
      ),
    );
    expect(own.kind).toBe("own-pull-request");

    const pending = await failure(
      client(() =>
        unprocessable("User can only have one pending review per pull request"),
      ).client.submitReview("PR_88", review),
    );
    expect(pending.kind).toBe("pending-review");
    expect(pending.message).toMatch(/not submitted yet/);

    const pendingRest = await failure(
      restClient(() =>
        restRefusal("user_id can only have one pending review per pull request"),
      ).client.addThread(head, { path: "a", side: "RIGHT", line: 1, startLine: null }, "x"),
    );
    expect(pendingRest.kind).toBe("pending-review");

    const line = await failure(
      client(() => unprocessable("Line could not be resolved")).client.submitReview(
        "PR_88",
        review,
      ),
    );
    expect(line.kind).toBe("line-not-in-diff");
    const lineRest = await failure(
      restClient(() => ({
        status: 422,
        body: { message: "Validation Failed", errors: ["could not be resolved"] },
      })).client.addThread(head, { path: "a", side: "RIGHT", line: 1, startLine: null }, "x"),
    );
    expect(lineRest.kind).toBe("line-not-in-diff");

    const other = await failure(
      restClient(() => restRefusal("body is too long")).client.addThread(
        head,
        { path: "a", side: "RIGHT", line: 1, startLine: null },
        "x",
      ),
    );
    expect(other).toMatchObject({
      kind: "unavailable",
      message: "GitHub refused it: body is too long",
    });
  });

  it("says which permission a token lacks to comment", async () => {
    const error = await failure(
      restClient(() => ({
        status: 403,
        body: { message: "Resource not accessible by personal access token" },
      })).client.addThread(head, { path: "a", side: "RIGHT", line: 1, startLine: null }, "x"),
    );
    expect(error.kind).toBe("forbidden");
    expect(error.message).toMatch(/repo scope.*Pull requests: read and write/s);
  });

  it("fails as GitHub being unreachable when it is", async () => {
    const { client: github } = client(() => ({ status: 502, body: { message: "Bad gateway" } }));
    expect((await failure(github.addComment("PR_88", "x"))).kind).toBe("unavailable");
  });
});

describe("problems", () => {
  const problem = (answer: FakeAnswer) => failure(client(() => answer).client.viewer());

  it("are sorted into kinds", async () => {
    expect(await problem({ status: 401, body: { message: "Bad credentials" } })).toMatchObject({
      kind: "auth",
    });
    expect(await problem({ status: 403, body: { message: "SAML enforcement" } })).toMatchObject({
      kind: "forbidden",
      message: expect.stringContaining("SAML enforcement") as string,
    });
    expect(await problem({ status: 500, body: { message: "Oops" } })).toMatchObject({
      kind: "unavailable",
      message: "GitHub answered with status 500.",
    });
    expect(
      await problem({
        body: { data: null, errors: [{ type: "FORBIDDEN", message: "no scope" }] },
      }),
    ).toMatchObject({ kind: "forbidden", message: "no scope" });
  });

  it("say when a rate limit ends", async () => {
    const reset = Math.floor(Date.now() / 1000) + 600;
    const headers = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(reset) };
    for (const answer of [
      { status: 403, headers, body: { message: "API rate limit exceeded" } },
      {
        headers,
        // GitHub answers a used-up GraphQL limit with status 200.
        body: { data: { viewer: null }, errors: [{ type: "RATE_LIMITED", message: "limit" }] },
      },
    ]) {
      const error = await problem(answer);
      expect(error.kind).toBe("rate-limited");
      expect(error.retryAt?.getTime()).toBe(reset * 1000);
    }
    const secondary = await problem({
      status: 403,
      headers: { "retry-after": "30" },
      body: { message: "secondary" },
    });
    expect(secondary.kind).toBe("rate-limited");
    expect(secondary.retryAt?.getTime()).toBeGreaterThan(Date.now() + 25_000);
  });

  it("include an answer that breaks off", async () => {
    const broken = (type: string, text: string) =>
      new Response(
        new ReadableStream({
          start: (stream) => stream.enqueue(new TextEncoder().encode(text)),
          pull: (stream) => stream.error(new TypeError("terminated")),
        }),
        { headers: { "content-type": `${type}; charset=utf-8` } },
      );
    const head = { data: { repository: { pullRequest: { headRefOid: "h", baseRefOid: "b" } } } };
    const github = createGitHubClient("secret-token", {
      fetch: (input, init) =>
        Promise.resolve(
          typeof init?.body === "string" && init.body.includes("query Head")
            ? Response.json(head)
            : (input as string).endsWith("/graphql")
              ? broken("application/json", '{"data":{"vi')
              : broken("application/vnd.github.v3.diff", "diff --git a/x b/x\n"),
        ),
    });
    for (const work of [github.viewer(), github.diff("acme", "shop", 88)]) {
      expect(await failure(work)).toMatchObject({ kind: "unavailable" });
    }
  });

  it("include an answer that is not GitHub's", async () => {
    expect(await problem({ body: "<html>Sign in to the network</html>" })).toMatchObject({
      kind: "unavailable",
      message: "GitHub's answer could not be read.",
    });
  });

  it("never carry the token", async () => {
    const offline = createGitHubClient("secret-token", {
      fetch: () => Promise.reject(new TypeError("fetch failed for secret-token")),
    });
    const error = await failure(offline.viewer());
    expect(error).toMatchObject({ kind: "unavailable", message: "GitHub could not be reached." });
    expect(JSON.stringify([error, error.stack, String(error.cause)])).not.toContain("secret-token");
  });
});
