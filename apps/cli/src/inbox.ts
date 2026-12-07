// The inbox: a snapshot in SQLite of the open pull requests that involve a
// person and those of the repositories they added, refreshed from GitHub.

import type { ApiError, InboxResponse, InboxRow, RepoRef, UserRef } from "@sift/api-types";
import { GitHubError, type PullRequestSnapshot } from "@sift/github";
import { and, desc, eq, notInArray } from "drizzle-orm";
import type { Db, Store } from "./db/open.ts";
import { inboxEntries, prefs, pullRequests, repos, trackedRepos } from "./db/schema.ts";
import { githubApiError, type GitHubAccess, type GitHubSession } from "./github-access.ts";
import { silent, type Logger } from "./log.ts";
import { saveRepo, saveSnapshot } from "./pull-request-store.ts";
import { decisionProgress, triageState } from "./triage-read.ts";
import type { TriageQueue } from "./triage/queue.ts";

/**
 * A refresh sooner than this after the last one is answered from the snapshot.
 * Switching windows back and forth asks for many, and each one spends the
 * person's GitHub rate limit, which their other tools share.
 */
const MIN_GAP_MS = { asked: 10_000, automatic: 60_000 };
/** Key in `prefs`: when this person's inbox was last refreshed. */
const SYNCED_AT = "inbox-synced-at";

interface SyncProblem extends ApiError {
  retryAt: Date | null;
}

export class Inbox {
  readonly #store: Store;
  readonly #access: GitHubAccess;
  readonly #now: () => number;
  #running: Promise<void> | null = null;
  /** When the last refresh ended, whatever its outcome. */
  #lastEnd = 0;
  #problem: SyncProblem | null = null;
  /** Problems of single repositories, by `repos.id`. */
  #repoProblems = new Map<number, string>();
  #closed = false;
  readonly #triage: TriageQueue | null;
  readonly #log: Logger;

  constructor(
    store: Store,
    access: GitHubAccess,
    now: () => number = Date.now,
    triage: TriageQueue | null = null,
    log: Logger = silent,
  ) {
    this.#store = store;
    this.#access = access;
    this.#now = now;
    this.#triage = triage;
    this.#log = log;
  }

  /**
   * Refresh from GitHub. Never throws: a problem is kept and reported by
   * `read`. Does nothing right after another refresh or during a rate limit.
   * @param reason "asked" when the person pressed a button
   */
  async sync(reason: keyof typeof MIN_GAP_MS = "automatic"): Promise<void> {
    if (this.#closed) return;
    if (this.#running) return this.#running;
    const now = this.#now();
    if (this.#problem?.retryAt && this.#problem.retryAt.getTime() > now) return;
    if (now - this.#lastEnd < MIN_GAP_MS[reason]) return;
    return this.#start();
  }

  /** Stop using the database. A refresh that is running is abandoned. */
  close(): void {
    this.#closed = true;
  }

  /** Refresh with what changed just now, even if a refresh is running or just ended. */
  async #syncAfresh(): Promise<void> {
    while (this.#running) await this.#running;
    if (!this.#closed) await this.#start();
  }

  #start(): Promise<void> {
    const started = this.#now();
    this.#running = this.#access
      .use((session) => this.#refresh(session))
      .then(
        () => {
          this.#problem = null;
          this.#log("inbox.refreshed", { ms: this.#now() - started });
        },
        (error: unknown) => {
          this.#problem = describe(error);
          this.#log("inbox.failed", { error: this.#problem.error });
        },
      )
      .finally(() => {
        this.#running = null;
        this.#lastEnd = this.#now();
      });
    return this.#running;
  }

  /** The stored snapshot. Starts a first refresh when there is none yet. */
  async read(): Promise<InboxResponse> {
    const { viewer } = await this.#access.session();
    const syncedAt = this.#syncedAt(viewer.login);
    if (syncedAt === null) void this.sync();
    return {
      viewer,
      rows: this.#rows(viewer),
      repos: this.#repos(viewer),
      syncedAt,
      syncing: this.#running !== null,
      syncError: this.#problem && {
        error: this.#problem.error,
        ...(this.#problem.code ? { code: this.#problem.code } : {}),
      },
    };
  }

  /** Show all open pull requests of a repository. */
  async track(owner: string, name: string): Promise<void> {
    const { identity, login } = await this.#access.use(async ({ client, viewer }) => ({
      identity: await client.repository(owner, name),
      login: viewer.login,
    }));
    const repo = saveRepo(this.#store.db, identity);
    this.#store.db
      .insert(trackedRepos)
      .values({ userLogin: login, repoId: repo.id })
      .onConflictDoNothing()
      .run();
    void this.#syncAfresh();
  }

  /** Back to only the pull requests that involve the person. */
  async untrack(owner: string, name: string): Promise<void> {
    const { db } = this.#store;
    const { viewer } = await this.#access.session();
    // A refresh that is running may still be adding this repository's pull requests.
    while (this.#running) await this.#running;
    const repo = db
      .select()
      .from(repos)
      .where(and(eq(repos.owner, owner), eq(repos.name, name)))
      .get();
    if (!repo) return;
    this.#repoProblems.delete(repo.id);
    db.transaction((tx) => {
      tx.delete(trackedRepos)
        .where(and(eq(trackedRepos.userLogin, viewer.login), eq(trackedRepos.repoId, repo.id)))
        .run();
      for (const { entry } of memberships(tx, viewer.login)) {
        const { pullRequestId, authored, reviewRequested, assigned, reviewed } = entry;
        if (authored || reviewRequested || assigned || reviewed) continue;
        const pr = tx
          .select({ repoId: pullRequests.repoId })
          .from(pullRequests)
          .where(eq(pullRequests.id, pullRequestId))
          .get();
        if (pr?.repoId === repo.id) removeEntry(tx, viewer.login, pullRequestId);
      }
    });
  }

  async #refresh({ client, viewer }: GitHubSession): Promise<void> {
    if (this.#closed) return;
    const { db } = this.#store;
    const tracked = trackedBy(db, viewer.login);

    const repoProblems = new Map<number, string>();
    const [involved, ...openIn] = await Promise.all([
      client.involvedPullRequests(viewer.login),
      ...tracked.map(async (repo) => {
        try {
          return await client.openPullRequests(repo.owner, repo.name);
        } catch (error) {
          // One repository that cannot be read must not hide the rest. A
          // problem that affects everything does end the refresh.
          const single =
            error instanceof GitHubError &&
            (error.kind === "not-found" || error.kind === "forbidden");
          if (!single) throw error;
          repoProblems.set(repo.id, error.message);
          return [];
        }
      }),
    ]);

    const authored = new Set(involved.authored);
    const reviewRequested = new Set(involved.reviewRequested);
    const assigned = new Set(involved.assigned);
    const reviewed = new Set(involved.reviewed);
    const found = new Set([
      ...authored,
      ...reviewRequested,
      ...assigned,
      ...reviewed,
      ...openIn.flat(),
    ]);

    // Also the ones that were in the inbox, to learn that they were merged or closed.
    if (this.#closed) return;
    const previous = memberships(db, viewer.login);
    const wanted = new Set(found);
    for (const { nodeId } of previous) if (nodeId !== null) wanted.add(nodeId);
    const snapshots = await client.snapshots([...wanted]);
    if (this.#closed) return;

    const now = new Date(this.#now());
    db.transaction((tx) => {
      const kept: number[] = [];
      const read = new Set<string>();
      const save = (snapshot: PullRequestSnapshot) => {
        const row = saveSnapshot(tx, snapshot, now);
        read.add(snapshot.nodeId);
        if (row.state !== "open" || !found.has(snapshot.nodeId)) return;
        kept.push(row.id);
        const why = {
          authored: authored.has(snapshot.nodeId),
          reviewRequested: reviewRequested.has(snapshot.nodeId),
          assigned: assigned.has(snapshot.nodeId),
          reviewed: reviewed.has(snapshot.nodeId),
        };
        tx.insert(inboxEntries)
          .values({ userLogin: viewer.login, pullRequestId: row.id, ...why })
          .onConflictDoUpdate({
            target: [inboxEntries.userLogin, inboxEntries.pullRequestId],
            set: why,
          })
          .run();
      };
      snapshots.forEach(save);
      // GitHub named these but did not say more; leave them as they were.
      for (const { entry, nodeId } of previous) {
        if (nodeId !== null && found.has(nodeId) && !read.has(nodeId)) {
          kept.push(entry.pullRequestId);
        }
      }
      tx.delete(inboxEntries)
        .where(
          and(
            eq(inboxEntries.userLogin, viewer.login),
            notInArray(inboxEntries.pullRequestId, kept),
          ),
        )
        .run();
      const mark = { value: now.toISOString() };
      tx.insert(prefs)
        .values({ userLogin: viewer.login, key: SYNCED_AT, ...mark })
        .onConflictDoUpdate({ target: [prefs.userLogin, prefs.key], set: mark })
        .run();
    });
    this.#repoProblems = repoProblems;
    // With automatic triage on, pull requests that request a review start runs.
    void this.#triage?.refreshed(viewer.login).catch((error: unknown) => {
      console.error(error);
    });
  }

  #syncedAt(login: string): string | null {
    const row = this.#store.db
      .select()
      .from(prefs)
      .where(and(eq(prefs.userLogin, login), eq(prefs.key, SYNCED_AT)))
      .get();
    return typeof row?.value === "string" ? row.value : null;
  }

  #rows(viewer: UserRef): InboxRow[] {
    const { db } = this.#store;
    return db
      .select({ entry: inboxEntries, pr: pullRequests, repo: repos })
      .from(inboxEntries)
      .innerJoin(pullRequests, eq(pullRequests.id, inboxEntries.pullRequestId))
      .innerJoin(repos, eq(repos.id, pullRequests.repoId))
      .where(and(eq(inboxEntries.userLogin, viewer.login), eq(pullRequests.state, "open")))
      .orderBy(desc(pullRequests.githubUpdatedAt))
      .all()
      .map(({ entry, pr, repo }) => ({
        repo: { owner: repo.owner, name: repo.name },
        number: pr.number,
        title: pr.title,
        url: pr.url,
        state: pr.state,
        isDraft: pr.isDraft,
        author: pr.author,
        labels: pr.labels,
        headRef: pr.headRef,
        headSha: pr.headSha,
        baseRef: pr.baseRef,
        updatedAt: pr.githubUpdatedAt.toISOString(),
        checks: pr.checkSummary,
        reviews: pr.reviewSummary,
        assignees: pr.assignees,
        unresolvedThreads: pr.unresolvedThreads,
        mergeable: pr.mergeable,
        involvement: {
          authored: entry.authored,
          reviewRequested: entry.reviewRequested,
          assigned: entry.assigned,
          reviewed: entry.reviewed,
        },
        triage: this.#triage
          ? this.#triage.state(pr.id, pr.headSha)
          : triageState(db, pr.id, pr.headSha),
        decisions: decisionProgress(db, pr.id, pr.headSha, {
          login: viewer.login,
          isAuthor: entry.authored,
        }),
      }));
  }

  #repos(viewer: UserRef): InboxResponse["repos"] {
    const { db } = this.#store;
    const counts = new Map<number, { repo: RepoRef; count: number; tracked: boolean }>();
    for (const repo of trackedBy(db, viewer.login)) {
      counts.set(repo.id, { repo, count: 0, tracked: true });
    }
    const listed = db
      .select({ repo: repos })
      .from(inboxEntries)
      .innerJoin(pullRequests, eq(pullRequests.id, inboxEntries.pullRequestId))
      .innerJoin(repos, eq(repos.id, pullRequests.repoId))
      .where(and(eq(inboxEntries.userLogin, viewer.login), eq(pullRequests.state, "open")))
      .all();
    for (const { repo } of listed) {
      const seen = counts.get(repo.id);
      if (seen) seen.count++;
      else counts.set(repo.id, { repo, count: 1, tracked: false });
    }
    return [...counts]
      .map(([id, { repo, count, tracked }]) => ({
        owner: repo.owner,
        name: repo.name,
        tracked,
        openPullRequests: count,
        error: this.#repoProblems.get(id) ?? null,
      }))
      .sort((a, b) => `${a.owner}/${a.name}`.localeCompare(`${b.owner}/${b.name}`));
  }
}

/** The repositories a person added. */
function trackedBy(db: Db, login: string) {
  return db
    .select({ repo: repos })
    .from(trackedRepos)
    .innerJoin(repos, eq(repos.id, trackedRepos.repoId))
    .where(eq(trackedRepos.userLogin, login))
    .all()
    .map((row) => row.repo);
}

function memberships(db: Db, login: string) {
  return db
    .select({ entry: inboxEntries, nodeId: pullRequests.nodeId })
    .from(inboxEntries)
    .innerJoin(pullRequests, eq(pullRequests.id, inboxEntries.pullRequestId))
    .where(eq(inboxEntries.userLogin, login))
    .all();
}

function removeEntry(db: Db, login: string, pullRequestId: number): void {
  db.delete(inboxEntries)
    .where(and(eq(inboxEntries.userLogin, login), eq(inboxEntries.pullRequestId, pullRequestId)))
    .run();
}

function describe(error: unknown): SyncProblem {
  if (error instanceof GitHubError) return { ...githubApiError(error), retryAt: error.retryAt };
  console.error(error);
  return { error: "Sift could not refresh the inbox because of an internal error.", retryAt: null };
}

/** Refresh now and every `intervalMs`. Returns a function that stops it. */
export function startPolling(inbox: Inbox, intervalMs: number): () => void {
  void inbox.sync();
  const timer = setInterval(() => void inbox.sync(), intervalMs);
  return () => clearInterval(timer);
}
