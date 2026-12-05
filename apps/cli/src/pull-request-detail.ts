// One pull request, read live from GitHub with a short cache, together with
// what Sift itself knows about it.

import type { PrDetail, PrDiff, UserRef } from "@sift/api-types";
import { parseDiff, type DiffFile } from "@sift/diff";
import { GitHubError, type GitHubClient, type PullRequestFull } from "@sift/github";
import { draftsOf } from "./comments-store.ts";
import type { Db, Store } from "./db/open.ts";
import type { pullRequests } from "./db/schema.ts";
import type { GitHubAccess } from "./github-access.ts";
import { saveSnapshot } from "./pull-request-store.ts";
import { marksOf, readTriage, triageState } from "./triage-read.ts";
import type { TriageQueue } from "./triage/queue.ts";

/** How long an answer from GitHub is reused. Tabs of one page load within it. */
const CACHE_MS = 10_000;
const MAX_CACHED = 50;
/** Diffs are only kept for the pull requests looked at last; one can be megabytes. */
const MAX_DIFFS = 10;

interface Live {
  pr: PullRequestFull;
  at: number;
}

/** A pull request as GitHub has it, for a write. */
export interface CurrentPullRequest {
  client: GitHubClient;
  viewer: UserRef;
  pr: PullRequestFull;
  /** Sift's row of it, saved from `pr`. */
  row: typeof pullRequests.$inferSelect;
  /** The diff of its head; null when GitHub would not send it. */
  files: DiffFile[] | null;
  /** Why `files` is null. */
  filesError: string | null;
}

export class PullRequestDetails {
  readonly #store: Store;
  readonly #access: GitHubAccess;
  readonly #now: () => number;
  /** Per client, so that another account never sees what this one could read. */
  #owner: GitHubClient | null = null;
  #live = new Map<string, Promise<Live>>();
  #diffs = new Map<string, Promise<PrDiff>>();
  /** The head and diff each pull request had at its last read, for drafts changed without GitHub. */
  #lastDiff = new Map<string, { headSha: string; files: DiffFile[] | null }>();
  readonly #triage: TriageQueue | null;

  constructor(
    store: Store,
    access: GitHubAccess,
    now: () => number = Date.now,
    triage: TriageQueue | null = null,
  ) {
    this.#store = store;
    this.#access = access;
    this.#now = now;
    this.#triage = triage;
  }

  #state(pullRequestId: number, headSha: string) {
    return this.#triage
      ? this.#triage.state(pullRequestId, headSha)
      : triageState(this.#store.db, pullRequestId, headSha);
  }

  /**
   * The pull request page's data. Stores the pull request, so one that Sift
   * has not seen before becomes known by opening it, and starts a triage run
   * when its head has none (see the triggers in docs/architecture.md, section 7).
   * @param fresh read from GitHub even if a recent answer is at hand
   */
  async read(owner: string, name: string, number: number, fresh = false): Promise<PrDetail> {
    return this.#access.use(async ({ client, viewer }) => {
      this.#forClient(client);
      let live = await this.#fetch(client, owner, name, number, fresh);
      let row = saveSnapshot(this.#store.db, live.pr.snapshot, new Date(live.at));
      const { db } = this.#store;
      await this.#triage?.opened(row, viewer.login);

      let state = this.#state(row.id, row.headSha);
      let liveDiff: PrDiff | null = null;
      let liveDiffError: string | null = null;
      if (state.summary === null || state.stale) {
        try {
          liveDiff = await this.#diff(client, live.pr);
          if (liveDiff.headSha !== live.pr.snapshot.headSha) {
            // Pushed to between the two reads; the rest has to be of the same commit.
            live = await this.#fetch(client, owner, name, number, true);
            row = saveSnapshot(db, live.pr.snapshot, new Date(live.at));
            await this.#triage?.opened(row, viewer.login);
            state = this.#state(row.id, row.headSha);
            liveDiff = await this.#diff(client, live.pr);
          }
          if (liveDiff.headSha !== live.pr.snapshot.headSha) {
            liveDiff = null;
            liveDiffError =
              "The pull request changed while its diff was read. Reload to try again.";
          }
        } catch (error) {
          // The page is useful without a diff, but not when GitHub refuses the token.
          if (!(error instanceof GitHubError) || error.kind === "auth") throw error;
          // It may hold a diff of another commit than the one that is shown.
          liveDiff = null;
          liveDiffError = error.message;
        }
      }

      const { pr } = live;
      const { snapshot } = pr;
      const triage = readTriage(db, row.id, row.headSha, viewer.login);
      // The diff of the head: the triaged one when it is current, the live one otherwise.
      const files =
        triage?.diff.headSha === snapshot.headSha ? triage.diff.files : (liveDiff?.files ?? null);
      this.#lastDiff.set(liveKey(owner, name, number), { headSha: snapshot.headSha, files });
      return {
        repo: { owner: snapshot.repo.owner, name: snapshot.repo.name },
        number: snapshot.number,
        title: snapshot.title,
        url: snapshot.url,
        state: snapshot.state,
        isDraft: snapshot.isDraft,
        author: snapshot.author,
        createdAt: pr.createdAt,
        updatedAt: snapshot.updatedAt,
        body: pr.body,
        head: { ref: snapshot.headRef, sha: snapshot.headSha },
        base: { ref: snapshot.baseRef, sha: pr.baseSha },
        labels: snapshot.labels,
        assignees: snapshot.assignees,
        additions: pr.additions,
        deletions: pr.deletions,
        changedFiles: pr.changedFiles,
        commits: pr.commits,
        checks: snapshot.checks,
        reviews: snapshot.reviews,
        mergeable: snapshot.mergeable,
        comments: pr.comments,
        threads: pr.threads,
        drafts: draftsOf(db, row.id, viewer.login, { headSha: snapshot.headSha, files }),
        viewedFiles: pr.viewedFiles,
        pendingReview: pr.pendingReview,
        lastReviewedSha: lastReviewed(db, row.id, viewer.login),
        triageState: state,
        triage,
        liveDiff,
        liveDiffError,
        fetchedAt: new Date(live.at).toISOString(),
      };
    });
  }

  /**
   * Tick a file as viewed on GitHub, or untick it.
   * @returns the page's data, read again from GitHub, so it shows what GitHub now holds
   */
  async setFileViewed(
    owner: string,
    name: string,
    number: number,
    path: string,
    viewed: boolean,
  ): Promise<PrDetail> {
    const before = await this.#access.use(async ({ client }) => {
      this.#forClient(client);
      // A cached answer is good enough for the pull request's node id.
      const live = await this.#fetch(client, owner, name, number, false);
      await client.setFileViewed(live.pr.snapshot.nodeId, path, viewed);
      return live;
    });
    // GitHub holds the mark now, whatever a read right after it says.
    const marked = (files: string[]) => [
      ...files.filter((one) => one !== path),
      ...(viewed ? [path] : []),
    ];
    let page: PrDetail;
    try {
      page = await this.read(owner, name, number, true);
    } catch {
      // The mark was made, so this must not fail: answer from what was read before it.
      const key = liveKey(owner, name, number);
      if (!this.#live.has(key)) {
        const pr = { ...before.pr, viewedFiles: marked(before.pr.viewedFiles) };
        // As if just read, so that the read below takes it whatever time the write took.
        remember(this.#live, key, Promise.resolve({ pr, at: this.#now() }), MAX_CACHED);
      }
      page = await this.read(owner, name, number);
    }
    return { ...page, viewedFiles: marked(page.viewedFiles) };
  }

  /**
   * Work with the pull request as GitHub has it, and the diff of its head.
   * @param fresh read from GitHub even if a recent answer is at hand
   */
  async current<T>(
    owner: string,
    name: string,
    number: number,
    fresh: boolean,
    work: (current: CurrentPullRequest) => Promise<T>,
  ): Promise<T> {
    return this.#access.use(async ({ client, viewer }) => {
      this.#forClient(client);
      const live = await this.#fetch(client, owner, name, number, fresh);
      const { db } = this.#store;
      const row = saveSnapshot(db, live.pr.snapshot, new Date(live.at));
      const triage = readTriage(db, row.id, row.headSha, viewer.login);
      let files: DiffFile[] | null = null;
      let filesError: string | null = null;
      if (triage?.diff.headSha === row.headSha) {
        files = triage.diff.files;
      } else {
        try {
          const diff = await this.#diff(client, live.pr);
          if (diff.headSha === row.headSha) files = diff.files;
          else
            filesError = "The pull request changed while its diff was read. Reload to try again.";
        } catch (error) {
          if (!(error instanceof GitHubError) || error.kind === "auth") throw error;
          filesError = error.message;
        }
      }
      return work({ client, viewer, pr: live.pr, row, files, filesError });
    });
  }

  /** The head and diff of the pull request when the page was last read, without asking GitHub. */
  lastDiff(
    owner: string,
    name: string,
    number: number,
  ): { headSha: string; files: DiffFile[] | null } | null {
    return this.#lastDiff.get(liveKey(owner, name, number)) ?? null;
  }

  /**
   * The page after a write that GitHub took. It is read again; when that
   * fails, the write must not look failed, so the page read before it stands in.
   * It stands in for this answer only: the next read asks GitHub, which has the write.
   */
  async afterWrite(
    owner: string,
    name: string,
    number: number,
    before: PullRequestFull,
  ): Promise<PrDetail> {
    try {
      return await this.read(owner, name, number, true);
    } catch {
      const key = liveKey(owner, name, number);
      if (this.#live.has(key)) return this.read(owner, name, number);
      // As if just read, so that the read below takes it whatever time the write took.
      const standIn = Promise.resolve({ pr: before, at: this.#now() });
      remember(this.#live, key, standIn, MAX_CACHED);
      try {
        return await this.read(owner, name, number);
      } finally {
        if (this.#live.get(key) === standIn) this.#live.delete(key);
      }
    }
  }

  /** Forget what another account read. */
  #forClient(client: GitHubClient): void {
    if (this.#owner === client) return;
    this.#owner = client;
    this.#live.clear();
    this.#diffs.clear();
  }

  async #fetch(
    client: GitHubClient,
    owner: string,
    name: string,
    number: number,
    fresh: boolean,
  ): Promise<Live> {
    const key = liveKey(owner, name, number);
    const cached = this.#live.get(key);
    if (cached && !fresh) {
      const live = await cached.catch(() => null);
      if (live && this.#now() - live.at < CACHE_MS) return live;
      // Somebody else may have asked again while this waited.
      const other = this.#live.get(key);
      if (other && other !== cached) return other;
    }
    const at = this.#now();
    const request = client.pullRequest(owner, name, number).then((pr) => ({ pr, at }));
    remember(this.#live, key, request, MAX_CACHED);
    return request;
  }

  async #diff(client: GitHubClient, pr: PullRequestFull): Promise<PrDiff> {
    const { repo, number, headSha } = pr.snapshot;
    const key = `${repo.nodeId}#${number}@${pr.baseSha}...${headSha}`;
    const cached = this.#diffs.get(key);
    if (cached) return cached;
    const request = client.diff(repo.owner, repo.name, number).then((diff): PrDiff => {
      const { files } = parseDiff(diff.text);
      const missingFiles = diff.fromFiles ? Math.max(0, pr.changedFiles - files.length) : 0;
      const partial =
        diff.omittedPaths.length > 0 || missingFiles > 0
          ? { omittedPaths: diff.omittedPaths, missingFiles }
          : null;
      return { headSha: diff.headSha, files, partial };
    });
    remember(this.#diffs, key, request, MAX_DIFFS);
    const diff = await request;
    if (diff.headSha !== headSha && this.#diffs.get(key) === request) this.#diffs.delete(key);
    return diff;
  }
}

const liveKey = (owner: string, name: string, number: number) =>
  `${owner}/${name}#${number}`.toLowerCase();

/** Keep a promise unless it fails, dropping the oldest entry over `max`. */
function remember<T>(map: Map<string, Promise<T>>, key: string, value: Promise<T>, max: number) {
  map.delete(key);
  map.set(key, value);
  value.catch(() => {
    if (map.get(key) === value) map.delete(key);
  });
  for (const oldest of map.keys()) {
    if (map.size <= max) break;
    map.delete(oldest);
  }
}

function lastReviewed(db: Db, pullRequestId: number, userLogin: string): string | null {
  return marksOf(db, pullRequestId, userLogin)?.lastReviewedSha ?? null;
}
