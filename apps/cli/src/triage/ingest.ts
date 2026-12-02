// Storing an accepted triage, in one transaction: the diff it was validated
// against, the run that made it, and the triage with what the inbox needs
// copied out. A second triage of the same head replaces the first.

import type { Triage } from "@sift/api-types";
import { and, eq } from "drizzle-orm";
import type { Db } from "../db/open.ts";
import { diffs, triageRuns, triages } from "../db/schema.ts";

type RunUpdate = Partial<typeof triageRuns.$inferInsert>;

export interface IngestInput {
  runId: number;
  pullRequestId: number;
  headSha: string;
  baseSha: string;
  diffText: string;
  triage: Triage;
  /** The rest of the run's row: model, usage, repair rounds, timings, notes. */
  run: RunUpdate;
  finishedAt: Date;
}

export function ingest(db: Db, input: IngestInput): { triageId: number; diffId: number } {
  const { triage } = input;
  const count = (level: string) => triage.files.filter((file) => file.attention === level).length;
  return db.transaction((tx) => {
    const diff = tx
      .insert(diffs)
      .values({
        pullRequestId: input.pullRequestId,
        headSha: input.headSha,
        baseSha: input.baseSha,
        content: input.diffText,
      })
      .onConflictDoUpdate({
        target: [diffs.pullRequestId, diffs.headSha],
        set: { baseSha: input.baseSha, content: input.diffText, createdAt: input.finishedAt },
      })
      .returning()
      .get();
    tx.update(triageRuns)
      .set({ ...input.run, status: "succeeded", error: null, finishedAt: input.finishedAt })
      .where(eq(triageRuns.id, input.runId))
      .run();
    tx.delete(triages)
      .where(
        and(eq(triages.pullRequestId, input.pullRequestId), eq(triages.headSha, input.headSha)),
      )
      .run();
    const row = tx
      .insert(triages)
      .values({
        pullRequestId: input.pullRequestId,
        headSha: input.headSha,
        runId: input.runId,
        diffId: diff.id,
        schemaVersion: triage.schemaVersion,
        content: JSON.stringify(triage),
        tier: triage.risk.tier,
        headline: triage.risk.headline,
        filesMustRead: count("must-read"),
        filesWorthALook: count("worth-a-look"),
        filesSkimOrSkip: count("skim-or-skip"),
        decisionCount: triage.decisions.length,
        hasWalkthrough: triage.walkthrough !== undefined,
        createdAt: input.finishedAt,
      })
      .returning()
      .get();
    return { triageId: row.id, diffId: diff.id };
  });
}
