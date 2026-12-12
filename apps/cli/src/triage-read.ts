// Reads what triage stores: triage runs, accepted triages and their diffs.

import type {
  DecisionResponse,
  PrTriage,
  Triage,
  TriagePhase,
  TriageProgress,
  TriageRun,
  TriageState,
  TriageSummary,
} from "@sift/api-types";
import { parseDiff } from "@sift/diff";
import { and, desc, eq, inArray, lt, ne, or, sql } from "drizzle-orm";
import type { Db } from "./db/open.ts";
import { decisionResponses, diffs, reviewMarks, triageRuns, triages } from "./db/schema.ts";

type RunRow = typeof triageRuns.$inferSelect;
type TriageRow = typeof triages.$inferSelect;

/** What the queue knows about the run it is running, beyond its row. */
export interface LiveRun {
  runId: number;
  phase: Exclude<TriagePhase, "waiting">;
  round: number | null;
  since: Date;
}

/** Where to find the live run, if any. */
export type LiveLookup = () => LiveRun | null;

/** How many runs will run before a queued one: the running one and those queued before it. */
export function runsAhead(db: Db, row: RunRow): number {
  const automatic = row.trigger === "automatic";
  const before = db
    .select({ n: sql<number>`count(*)` })
    .from(triageRuns)
    .where(
      and(
        eq(triageRuns.status, "queued"),
        ne(triageRuns.id, row.id),
        // The person's own runs go first, then by when they were queued.
        automatic
          ? or(ne(triageRuns.trigger, "automatic"), lt(triageRuns.id, row.id))
          : and(ne(triageRuns.trigger, "automatic"), lt(triageRuns.id, row.id)),
      ),
    )
    .get();
  const running = db
    .select({ n: sql<number>`count(*)` })
    .from(triageRuns)
    .where(eq(triageRuns.status, "running"))
    .get();
  return (before?.n ?? 0) + (running?.n ?? 0);
}

function progressOf(db: Db, row: RunRow, live: LiveLookup | undefined): TriageProgress | null {
  if (row.status === "queued") {
    return {
      phase: "waiting",
      ahead: runsAhead(db, row),
      round: null,
      phaseSince: row.queuedAt.toISOString(),
    };
  }
  if (row.status !== "running") return null;
  const current = live?.();
  if (current?.runId === row.id) {
    return {
      phase: current.phase,
      ahead: null,
      round: current.round,
      phaseSince: current.since.toISOString(),
    };
  }
  // Running elsewhere, such as `sift triage` on the command line.
  return {
    phase: "analysing",
    ahead: null,
    round: null,
    phaseSince: (row.startedAt ?? row.queuedAt).toISOString(),
  };
}

export function toRun(db: Db, row: RunRow, live?: LiveLookup): TriageRun {
  const cost = row.usage?.costUsd;
  return {
    id: row.id,
    headSha: row.headSha,
    status: row.status,
    trigger: row.trigger,
    provider: row.provider,
    model: row.model,
    effort: row.effort,
    repairRounds: row.repairRounds,
    queuedAt: row.queuedAt.toISOString(),
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    progress: progressOf(db, row, live),
    error: row.error,
    failureKind: row.status === "failed" ? (row.failureKind ?? "agent-error") : null,
    notes: row.notes,
    costUsd: typeof cost === "number" ? cost : null,
  };
}

function toSummary(row: TriageRow): TriageSummary {
  return {
    headSha: row.headSha,
    tier: row.tier,
    headline: row.headline,
    files: {
      mustRead: row.filesMustRead,
      worthALook: row.filesWorthALook,
      skimOrSkip: row.filesSkimOrSkip,
    },
    decisions: row.decisionCount,
    hasWalkthrough: row.hasWalkthrough,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The triage to show: of this head if there is one, otherwise the newest. */
export function shownTriage(db: Db, pullRequestId: number, headSha: string): TriageRow | undefined {
  return db
    .select()
    .from(triages)
    .where(eq(triages.pullRequestId, pullRequestId))
    .orderBy(desc(sql`${triages.headSha} = ${headSha}`), desc(triages.createdAt), desc(triages.id))
    .limit(1)
    .get();
}

function newestRun(
  db: Db,
  pullRequestId: number,
  headSha: string,
  statuses: RunRow["status"][],
  live?: LiveLookup,
): TriageRun | null {
  const row = db
    .select()
    .from(triageRuns)
    .where(
      and(
        eq(triageRuns.pullRequestId, pullRequestId),
        eq(triageRuns.headSha, headSha),
        inArray(triageRuns.status, statuses),
      ),
    )
    .orderBy(desc(triageRuns.id))
    .limit(1)
    .get();
  return row ? toRun(db, row, live) : null;
}

/** Whether a triage of this head is stored. */
export function hasTriage(db: Db, pullRequestId: number, headSha: string): boolean {
  return (
    db
      .select({ id: triages.id })
      .from(triages)
      .where(and(eq(triages.pullRequestId, pullRequestId), eq(triages.headSha, headSha)))
      .get() !== undefined
  );
}

export function triageState(
  db: Db,
  pullRequestId: number,
  headSha: string,
  live?: LiveLookup,
): TriageState {
  const shown = shownTriage(db, pullRequestId, headSha);
  return {
    summary: shown ? toSummary(shown) : null,
    stale: shown !== undefined && shown.headSha !== headSha,
    activeRun: newestRun(db, pullRequestId, headSha, ["queued", "running"], live),
    lastRun: newestRun(db, pullRequestId, headSha, ["succeeded", "failed", "superseded"]),
  };
}

/** This person's answers to the decisions of one triage. */
export function responsesFor(db: Db, triage: TriageRow, userLogin: string): DecisionResponse[] {
  return db
    .select()
    .from(decisionResponses)
    .where(
      and(
        eq(decisionResponses.pullRequestId, triage.pullRequestId),
        eq(decisionResponses.triageId, triage.id),
        eq(decisionResponses.userLogin, userLogin),
      ),
    )
    .orderBy(decisionResponses.id)
    .all()
    .map((row) => ({
      decisionId: row.decisionId,
      role: row.role,
      answer: row.answer,
      headSha: row.headSha,
      githubThreadId: row.githubThreadId,
      userLogin: row.userLogin,
      answeredAt: row.updatedAt.toISOString(),
    }));
}

/** Decisions of the shown triage, and how many of them this person has dealt with. */
export function decisionProgress(
  db: Db,
  pullRequestId: number,
  headSha: string,
  person: { login: string; isAuthor: boolean },
): { total: number; answered: number } | null {
  const shown = shownTriage(db, pullRequestId, headSha);
  if (!shown) return null;
  const answered = new Set(responsesFor(db, shown, person.login).map((r) => r.decisionId));
  if (person.isAuthor) {
    // Stating a decision in the description is the author's answer to it.
    const { decisions } = JSON.parse(shown.content) as Triage;
    for (const decision of decisions) {
      if (decision.source === "description") answered.add(decision.id);
    }
  }
  return { total: shown.decisionCount, answered: answered.size };
}

/** The shown triage in full, with the diff it was validated against. */
export function readTriage(
  db: Db,
  pullRequestId: number,
  headSha: string,
  userLogin: string,
): PrTriage | null {
  const shown = shownTriage(db, pullRequestId, headSha);
  if (!shown) return null;
  const diff = db.select().from(diffs).where(eq(diffs.id, shown.diffId)).get();
  if (!diff) return null;
  const run =
    shown.runId === null
      ? undefined
      : db.select().from(triageRuns).where(eq(triageRuns.id, shown.runId)).get();
  const marks = marksOf(db, pullRequestId, userLogin);
  return {
    id: shown.id,
    // Validated when it was stored.
    triage: JSON.parse(shown.content) as Triage,
    diff: { headSha: diff.headSha, files: parseDiff(diff.content).files, partial: null },
    responses: responsesFor(db, shown, userLogin),
    // Marks of another triage name steps of that one.
    viewedSteps: marks?.viewedStepsTriageId === shown.id ? marks.viewedSteps : [],
    createdAt: shown.createdAt.toISOString(),
    provider: run?.provider ?? null,
    model: run?.model ?? null,
    effort: run?.effort ?? null,
  };
}

/** What this person has marked on the pull request, if anything. */
export function marksOf(db: Db, pullRequestId: number, userLogin: string) {
  return db
    .select()
    .from(reviewMarks)
    .where(and(eq(reviewMarks.pullRequestId, pullRequestId), eq(reviewMarks.userLogin, userLogin)))
    .get();
}
