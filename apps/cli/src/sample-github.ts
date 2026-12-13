// A stand-in for GitHub that serves the made-up pull request of
// fixtures/acme-shop-88 in several states, each as a pull request of its own.
//
// To add a state: add an entry to SAMPLE_PULL_REQUESTS, and if it needs
// anything Sift itself stores, a case in `seedTriage` of sample.ts.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CheckItem,
  CheckSummary,
  PrComment,
  PrCommit,
  ReviewThread,
  UserRef,
} from "@sift/api-types";
import {
  GitHubError,
  type GitHubClient,
  type PullRequestFull,
  type RepoIdentity,
} from "@sift/github";
import { parseDiff, type DiffFile } from "@sift/diff";
import { commentLines } from "./comment-lines.ts";
import { memoryWrites } from "./memory-writes.ts";
import { SAMPLE_DIR } from "./paths.ts";
import { sampleFileText } from "./sample-files.ts";
import { UNUSUAL_HEAD, unusualDiff } from "./sample-unusual.ts";

/** The person sample mode shows Sift to: the requested reviewer of the sample. */
export const SAMPLE_VIEWER = "dnovak";

/** The head commit of the fixture, which both its triages describe. */
export const SAMPLE_HEAD = "20565a6b885a30e5b91e657bc94c42c4116a91f1";
/** A commit after the triaged one. Made up; the fixture's repository does not have it. */
const NEWER_HEAD = "7d1f0c93be24a86f5c0e9a1b3d7784ce52f6a0d8";
const BASE_SHA = "b4c19e7a5f0d4d1c8a2e6f3390d87b15ac42e6f1";

export type SampleState =
  "triaged" | "triaged-by-agent" | "never-triaged" | "stale" | "analyzing" | "failed" | "unusual";

export interface SamplePullRequest {
  number: number;
  state: SampleState;
  /** Added to the title, so that the states can be told apart in the inbox. */
  suffix: string;
  headSha: string;
  /** Whether it has the comments, review threads, approval and viewed file. */
  discussed: boolean;
}

export const SAMPLE_PULL_REQUESTS: SamplePullRequest[] = [
  { number: 88, state: "triaged", suffix: "", headSha: SAMPLE_HEAD, discussed: true },
  {
    number: 89,
    state: "triaged-by-agent",
    suffix: " (triage written by the agent)",
    headSha: SAMPLE_HEAD,
    discussed: false,
  },
  {
    number: 90,
    state: "never-triaged",
    suffix: " (never triaged)",
    headSha: SAMPLE_HEAD,
    discussed: false,
  },
  {
    number: 91,
    state: "stale",
    suffix: " (triage of an older commit)",
    headSha: NEWER_HEAD,
    discussed: true,
  },
  {
    number: 92,
    state: "analyzing",
    suffix: " (being analyzed)",
    headSha: SAMPLE_HEAD,
    discussed: false,
  },
  {
    number: 93,
    state: "failed",
    suffix: " (triage failed)",
    headSha: SAMPLE_HEAD,
    discussed: false,
  },
  {
    number: 94,
    state: "unusual",
    suffix: " (files without lines, removed lines)",
    headSha: UNUSUAL_HEAD,
    discussed: true,
  },
];

export const readSample = (name: string) => readFileSync(join(SAMPLE_DIR, name), "utf8");

/** What one of the commits after the fixture's has beyond it. */
interface LaterCommit {
  headline: string;
  additions: number;
  deletions: number;
  files: number;
  diff: (diff: string) => string;
}

const LATER: Partial<Record<string, LaterCommit>> = {
  [NEWER_HEAD]: {
    headline: "Say that invoices follow today's rules",
    additions: 1,
    deletions: 0,
    files: 0,
    diff: newerDiff,
  },
  [UNUSUAL_HEAD]: {
    headline: "Replace the old shipping notice",
    additions: 0,
    deletions: 10,
    files: 4,
    diff: unusualDiff,
  },
};

/** The diff of the sample at one of its commits. */
export function sampleDiff(headSha: string): string {
  const diff = readSample("pr.diff");
  return LATER[headSha]?.diff(diff) ?? diff;
}

/** The parts of pr.json that are used; the shape of `gh pr view --json`. */
interface SampleMetadata {
  title: string;
  author: { login: string };
  baseRefName: string;
  headRefName: string;
  createdAt: string;
  updatedAt: string;
  additions: number;
  deletions: number;
  changedFiles: number;
  labels: { name: string; color: string }[];
  reviewRequests: { login: string }[];
  body: string;
  commits: {
    oid: string;
    messageHeadline: string;
    authoredDate: string;
    authors: { login: string }[];
  }[];
  statusCheckRollup: { name: string; conclusion: string }[];
}

const REPO: RepoIdentity = { nodeId: "R_sample_shop", owner: "acme", name: "shop" };
const user = (login: string): UserRef => ({ login, avatarUrl: null });

function replaceOnce(text: string, search: string, replacement: string): string {
  if (text.split(search).length !== 2) throw new Error(`The sample diff has no single: ${search}`);
  return text.replace(search, () => replacement);
}

/** The sample diff one commit later: a comment added above line 7 of renderInvoice.ts. */
function newerDiff(diff: string): string {
  const totals = "   const totals = computeTotals(order.basket, order.coupon);\n";
  let text = replaceOnce(
    diff,
    totals,
    "+  // Follows today's rules, not those of the day the order was placed.\n" + totals,
  );
  text = replaceOnce(
    text,
    "@@ -6,6 +6,7 @@ import type { Order }",
    "@@ -6,6 +6,8 @@ import type { Order }",
  );
  return replaceOnce(text, "@@ -16,7 +17,7 @@", "@@ -16,7 +18,7 @@");
}

function conversation(
  { number, state }: SamplePullRequest,
  url: string,
): Pick<PullRequestFull, "comments" | "threads"> {
  let next = 0;
  const comment = (
    login: string,
    createdAt: string,
    body: string,
    review: PrComment["review"] = null,
  ): PrComment => {
    const id = ++next;
    return {
      id: `C_sample_${number}_${id}`,
      review,
      author: user(login),
      body,
      createdAt,
      url: `${url}#sample-comment-${id}`,
    };
  };
  const thread = (
    id: number,
    place: Pick<ReviewThread, "path" | "line" | "isResolved" | "isOutdated"> &
      Partial<Pick<ReviewThread, "side" | "startLine">>,
    comments: PrComment[],
  ): ReviewThread => ({
    id: `T_sample_${number}_${id}`,
    side: "RIGHT",
    startLine: null,
    ...place,
    comments,
  });

  return {
    comments: [
      comment(
        "lena-b",
        "2026-11-24T16:20:00Z",
        "I tried the banner on staging:\n\n" +
          "| Basket | Banner |\n| --- | --- |\n| $30.00 | *Add $20.00 more* |\n| $50.00 | **Your order ships free.** |\n\n" +
          "![Banner at $30](https://images.example.com/banner-30.png)\n\n" +
          "The copy is in the [pricing notes](https://docs.example.com/pricing).\n\n" +
          '<details><summary>Banner at $50</summary>\n\n<img src="https://images.example.com/banner-50.png" alt="Banner at $50" width="400">\n\n</details>',
      ),
      comment(
        "lena-b",
        "2026-11-25T09:05:00Z",
        "Looks right to me with the flag off.\n\n- [x] Checkout\n- [ ] Invoices: ask `dnovak`\n\n" +
          "> Turning it on changes order totals.\n\nThat needs a date.",
        "approved",
      ),
    ],
    threads: [
      thread(1, { path: "src/orders/totals.ts", line: 39, isResolved: false, isOutdated: false }, [
        comment(
          "lena-b",
          "2026-11-24T16:31:00Z",
          "Should this be `>` or `>=`? The brief says *$50 or more*.",
        ),
        comment("mira-k", "2026-11-24T17:02:00Z", "`>=`. The test covers exactly $50.00."),
      ]),
      thread(2, { path: "locales/fr.json", line: 7, isResolved: true, isOutdated: false }, [
        comment(
          "dnovak",
          "2026-11-24T16:45:00Z",
          "Is **dès 50 €** right while the threshold is in dollars?",
        ),
        comment("mira-k", "2026-11-24T17:10:00Z", "For the trial, yes. Only the US shop has it."),
      ]),
      thread(
        3,
        {
          path: "src/checkout/FreeShippingBanner.tsx",
          line: null,
          isResolved: false,
          isOutdated: true,
        },
        [
          comment(
            "lena-b",
            "2026-11-24T11:15:00Z",
            '`role="status"` is missing here, so screen readers stay silent.',
          ),
        ],
      ),
      ...(state === "unusual"
        ? [
            thread(
              4,
              {
                path: "src/orders/totals.ts",
                side: "LEFT",
                line: 37,
                isResolved: false,
                isOutdated: false,
              },
              [comment("lena-b", "2026-11-25T11:00:00Z", "This was easier to read.")],
            ),
            thread(
              5,
              {
                path: "src/checkout/ShippingNotice.tsx",
                side: "LEFT",
                startLine: 6,
                line: 8,
                isResolved: true,
                isOutdated: false,
              },
              [comment("lena-b", "2026-11-25T11:02:00Z", "Is this used on the cart page?")],
            ),
          ]
        : []),
    ],
  };
}

function sampleChecks(metadata: SampleMetadata): CheckSummary {
  const items = metadata.statusCheckRollup.map(({ name, conclusion }): CheckItem => {
    const passed = conclusion === "SUCCESS";
    return {
      name,
      status: passed ? "passed" : "skipped",
      url: null,
      durationSeconds: passed ? 192 : null,
    };
  });
  const passed = items.filter((item) => item.status === "passed").length;
  return { total: passed, passed, failed: 0, pending: 0, items };
}

function pullRequest(sample: SamplePullRequest, metadata: SampleMetadata): PullRequestFull {
  const { number, suffix, headSha, discussed } = sample;
  const url = `https://github.com/acme/shop/pull/${number}`;
  const later = LATER[headSha];
  const { comments, threads } = discussed
    ? conversation(sample, url)
    : { comments: [], threads: [] };
  const commits = metadata.commits.map((commit): PrCommit => ({
    sha: commit.oid,
    messageHeadline: commit.messageHeadline,
    author: user(commit.authors[0]?.login ?? metadata.author.login),
    authoredAt: commit.authoredDate,
  }));
  if (later) {
    commits.push({
      sha: headSha,
      messageHeadline: later.headline,
      author: user(metadata.author.login),
      authoredAt: "2026-11-25T10:30:00Z",
    });
  }
  return {
    snapshot: {
      nodeId: `PR_sample_${number}`,
      repo: REPO,
      number,
      title: metadata.title + suffix,
      url,
      state: "open",
      isDraft: false,
      author: user(metadata.author.login),
      headRef: metadata.headRefName,
      headSha,
      baseRef: metadata.baseRefName,
      labels: metadata.labels,
      assignees: [],
      checks: sampleChecks(metadata),
      reviews: {
        approvedBy: discussed ? [user("lena-b")] : [],
        changesRequestedBy: [],
        requestedReviewers: metadata.reviewRequests.map(({ login }) => user(login)),
      },
      unresolvedThreads: threads.filter((thread) => !thread.isResolved).length,
      mergeable: "mergeable",
      updatedAt: later ? "2026-11-25T10:31:00Z" : metadata.updatedAt,
    },
    createdAt: metadata.createdAt,
    body: metadata.body,
    baseSha: BASE_SHA,
    additions: metadata.additions + (later?.additions ?? 0),
    deletions: metadata.deletions + (later?.deletions ?? 0),
    changedFiles: metadata.changedFiles + (later?.files ?? 0),
    commits,
    comments,
    threads,
    viewedFiles: discussed ? ["locales/de.json"] : [],
    pendingReview: null,
    withheld: [],
  };
}

/** What GitHub would say about a sample pull request. */
export function samplePullRequest(sample: SamplePullRequest): PullRequestFull {
  return pullRequest(sample, JSON.parse(readSample("pr.json")) as SampleMetadata);
}

/** A GitHub that holds the sample pull requests and nothing else. */
export function createSampleClient(): GitHubClient {
  const pulls = SAMPLE_PULL_REQUESTS.map(samplePullRequest);
  const ids = pulls.map((pr) => pr.snapshot.nodeId);

  const isRepo = (owner: string, name: string) =>
    owner.toLowerCase() === REPO.owner && name.toLowerCase() === REPO.name;
  const find = (owner: string, name: string, number: number): PullRequestFull => {
    const found = pulls.find((pr) => isRepo(owner, name) && pr.snapshot.number === number);
    if (found) return found;
    throw new GitHubError(
      "not-found",
      `The sample has no pull request ${owner}/${name}#${number}.`,
    );
  };

  // Parsed once per commit: a review checks every comment's lines.
  const parsed = new Map<string, DiffFile[]>();
  const filesAt = (headSha: string) => {
    let files = parsed.get(headSha);
    if (!files) parsed.set(headSha, (files = parseDiff(sampleDiff(headSha)).files));
    return files;
  };

  // `async`, so that a problem is a rejected promise, as it is with GitHub.
  return {
    // Comments and reviews are kept in memory too.
    ...memoryWrites({
      pulls: () => pulls,
      viewer: () => user(SAMPLE_VIEWER),
      inDiff: (pr, place) => commentLines(filesAt(pr.snapshot.headSha), place) !== null,
    }),
    viewer: async () => user(SAMPLE_VIEWER),
    involvedPullRequests: async () => ({
      authored: [],
      reviewRequested: ids,
      assigned: [],
      reviewed: [],
    }),
    repository: async (owner, name) => {
      if (isRepo(owner, name)) return REPO;
      throw new GitHubError("not-found", `The sample has no repository ${owner}/${name}.`);
    },
    openPullRequests: async (owner, name) => (isRepo(owner, name) ? ids : []),
    snapshots: async (wanted) =>
      pulls.map((pr) => pr.snapshot).filter((snapshot) => wanted.includes(snapshot.nodeId)),
    pullRequest: async (owner, name, number) => find(owner, name, number),
    // Kept in memory, so the whole page can be tried without GitHub.
    setFileViewed: async (pullRequestId, path, viewed) => {
      const pr = pulls.find((one) => one.snapshot.nodeId === pullRequestId);
      if (!pr) throw new GitHubError("not-found", "The sample has no such pull request.");
      const others = pr.viewedFiles.filter((one) => one !== path);
      pr.viewedFiles = viewed ? [...others, path] : others;
    },
    fileText: async (owner, name, sha, path) => {
      if (!isRepo(owner, name) || !pulls.some((pr) => pr.snapshot.headSha === sha)) {
        throw new GitHubError("not-found", `The sample has no file ${path} at that commit.`);
      }
      return sampleFileText(filesAt(sha), path);
    },
    diff: async (owner, name, number) => {
      const { headSha } = find(owner, name, number).snapshot;
      return {
        text: sampleDiff(headSha),
        omittedPaths: [],
        fromFiles: false,
        listedFiles: null,
        headSha,
        baseSha: BASE_SHA,
      };
    },
  };
}
