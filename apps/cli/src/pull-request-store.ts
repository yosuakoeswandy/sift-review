// Writes pull request snapshots to SQLite.

import type { PullRequestSnapshot, RepoIdentity } from "@sift/github";
import { and, eq, ne } from "drizzle-orm";
import type { Db } from "./db/open.ts";
import { pullRequests, repos } from "./db/schema.ts";

export type RepoRow = typeof repos.$inferSelect;
export type PullRequestRow = typeof pullRequests.$inferSelect;

/** The stored repository, created or renamed as GitHub has it. */
export function saveRepo(db: Db, repo: RepoIdentity): RepoRow {
  const { nodeId, owner, name } = repo;
  return db.transaction((tx) => {
    const byName = tx
      .select()
      .from(repos)
      .where(and(eq(repos.owner, owner), eq(repos.name, name)))
      .get();
    const known = tx.select().from(repos).where(eq(repos.nodeId, nodeId)).get();

    if (known) {
      if (known.owner === owner && known.name === name) return known;
      // Renamed on GitHub. If another repository had this name before, its
      // own new name is not known yet, so give it one that cannot clash.
      if (byName) {
        tx.update(repos)
          .set({ name: `${byName.name}~${byName.id}` })
          .where(and(eq(repos.id, byName.id), ne(repos.id, known.id)))
          .run();
      }
      return tx.update(repos).set({ owner, name }).where(eq(repos.id, known.id)).returning().get();
    }
    if (byName?.nodeId === null) {
      return tx.update(repos).set({ nodeId }).where(eq(repos.id, byName.id)).returning().get();
    }
    if (byName) {
      // A different repository now has this name.
      tx.update(repos)
        .set({ name: `${byName.name}~${byName.id}` })
        .where(eq(repos.id, byName.id))
        .run();
    }
    return tx.insert(repos).values({ nodeId, owner, name }).returning().get();
  });
}

/** Store a snapshot, replacing the previous one of the same pull request. */
export function saveSnapshot(db: Db, snapshot: PullRequestSnapshot, now: Date): PullRequestRow {
  const repo = saveRepo(db, snapshot.repo);
  const values = {
    repoId: repo.id,
    number: snapshot.number,
    nodeId: snapshot.nodeId,
    title: snapshot.title,
    url: snapshot.url,
    author: snapshot.author,
    state: snapshot.state,
    isDraft: snapshot.isDraft,
    headRef: snapshot.headRef,
    headSha: snapshot.headSha,
    baseRef: snapshot.baseRef,
    labels: snapshot.labels,
    assignees: snapshot.assignees,
    checkSummary: snapshot.checks,
    reviewSummary: snapshot.reviews,
    unresolvedThreads: snapshot.unresolvedThreads,
    mergeable: snapshot.mergeable,
    githubUpdatedAt: new Date(snapshot.updatedAt),
    syncedAt: now,
  };
  return db
    .insert(pullRequests)
    .values(values)
    .onConflictDoUpdate({ target: [pullRequests.repoId, pullRequests.number], set: values })
    .returning()
    .get();
}
