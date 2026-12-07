// How much a shared Sift may spend on runs in a day, and what it has spent.
// Runs are counted from `triage_runs`; money is what the agent tool reported
// for each run. Days and months are those of UTC.
// docs/architecture.md, section 13 (Limits).

import type { PersonSpending, Spending, SpendingTotals, TriageTrigger } from "@sift/api-types";
import { eq, gte, or } from "drizzle-orm";
import type { Db } from "../db/open.ts";
import { triageRuns } from "../db/schema.ts";

/** The limits of a deployment. Null for none. */
export interface RunLimits {
  /** Runs a day, of everybody together. */
  runsPerDay: number | null;
  /** Runs a day that one person may cause. */
  runsPerPersonPerDay: number | null;
  /** Dollars a day, by the costs the agent tool reports. */
  usdPerDay: number | null;
}

/** The variables of the limits, for messages and the settings page. */
export const LIMIT_NAMES = {
  runsPerDay: "SIFT_LIMIT_RUNS_PER_DAY",
  runsPerPersonPerDay: "SIFT_LIMIT_RUNS_PER_PERSON_PER_DAY",
  usdPerDay: "SIFT_LIMIT_USD_PER_DAY",
} as const;

/**
 * Automatic runs stop at this share of a limit, so that what is left of the
 * day goes to the runs people ask for.
 */
export const AUTOMATIC_SHARE = 0.8;

export interface LimitReached {
  /** Which limit. */
  limit: keyof RunLimits;
  /** What is reached and when it ends, for the person who asked. */
  message: string;
  /** When the day's count starts again. */
  resetsAt: Date;
  /** Seconds until then. */
  retryAfterSeconds: number;
}

/** Thrown when a person asks for a run that a limit refuses. */
export class LimitReachedError extends Error {
  override name = "LimitReachedError";
  readonly reached: LimitReached;
  constructor(reached: LimitReached) {
    super(reached.message);
    this.reached = reached;
  }
}

/** The start of the UTC day of `now`, and of the next one. */
export function dayOf(now: Date): { since: Date; until: Date } {
  const since = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return { since: new Date(since), until: new Date(since + 24 * 60 * 60_000) };
}

function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

interface Counted {
  login: string;
  trigger: TriageTrigger;
  /** When it counts from: its start, or now for one that waits. */
  at: Date;
  costUsd: number | null;
  /** The agent ended without reporting a cost, as when it is stopped mid-round. */
  withoutCost: boolean;
}

/**
 * The runs since `since` that count: those waiting, those running, and those
 * whose agent ran. A run that ended while Sift was still preparing it (GitHub
 * or git failed, the head moved) spent nothing and is left out; one that Sift
 * was stopped under is counted, since its agent may have run.
 */
function countedRuns(db: Db, since: Date, now: Date): Counted[] {
  return db
    .select({
      login: triageRuns.requestedBy,
      trigger: triageRuns.trigger,
      status: triageRuns.status,
      failureKind: triageRuns.failureKind,
      startedAt: triageRuns.startedAt,
      usage: triageRuns.usage,
      timings: triageRuns.timings,
    })
    .from(triageRuns)
    .where(or(eq(triageRuns.status, "queued"), gte(triageRuns.startedAt, since)))
    .all()
    .filter(
      (row) =>
        row.status === "queued" ||
        row.status === "running" ||
        row.timings?.agent !== undefined ||
        row.failureKind === "interrupted",
    )
    .map((row) => {
      const cost = row.usage?.costUsd;
      const costUsd = typeof cost === "number" && Number.isFinite(cost) ? cost : null;
      const ended = row.status !== "queued" && row.status !== "running";
      return {
        login: row.login,
        trigger: row.trigger,
        at: row.status === "queued" ? now : (row.startedAt ?? now),
        costUsd,
        withoutCost: ended && costUsd === null,
      };
    });
}

function totals(runs: Counted[]): SpendingTotals {
  return {
    runs: runs.length,
    costUsd: runs.reduce((sum, run) => sum + (run.costUsd ?? 0), 0),
    runsWithoutCost: runs.filter((run) => run.withoutCost).length,
  };
}

/** What was spent today and this month, and who caused how many runs. */
export function spending(db: Db, limits: RunLimits, now: Date): Spending {
  const day = dayOf(now);
  const month = countedRuns(db, monthStart(now), now);
  const today = month.filter((run) => run.at >= day.since);
  const people = new Map<string, PersonSpending>();
  for (const run of month) {
    const key = run.login.toLowerCase();
    const person = people.get(key) ?? {
      login: run.login,
      runsToday: 0,
      runsThisMonth: 0,
      automaticThisMonth: 0,
      costUsdThisMonth: 0,
    };
    person.runsThisMonth++;
    if (run.at >= day.since) person.runsToday++;
    if (run.trigger === "automatic") person.automaticThisMonth++;
    person.costUsdThisMonth += run.costUsd ?? 0;
    people.set(key, person);
  }
  return {
    today: totals(today),
    month: totals(month),
    people: [...people.values()].sort(
      (a, b) => b.runsThisMonth - a.runsThisMonth || a.login.localeCompare(b.login),
    ),
    limits,
    limitNames: LIMIT_NAMES,
    automaticShare: AUTOMATIC_SHARE,
    dayEnds: day.until.toISOString(),
  };
}

/** "in 5 hours", "in 12 minutes". */
function fromNow(until: Date, now: Date): string {
  const minutes = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / 60_000));
  if (minutes < 60) return `in ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  return `in ${hours} hour${hours === 1 ? "" : "s"}`;
}

function runsADay(count: number): string {
  return `${count} run${count === 1 ? "" : "s"} a day`;
}

function dollars(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

/** A limit reached on the day of `now`, with the message `say` gives for the time it ends. */
function reachedOn(
  limit: keyof RunLimits,
  now: Date,
  say: (again: string) => string,
): LimitReached {
  const day = dayOf(now);
  return {
    limit,
    message: say(`at 00:00 UTC, ${fromNow(day.until, now)}`),
    resetsAt: day.until,
    retryAfterSeconds: Math.max(1, Math.ceil((day.until.getTime() - now.getTime()) / 1000)),
  };
}

function moneyReached(
  limits: RunLimits,
  today: Counted[],
  share: number,
  now: Date,
): LimitReached | null {
  const spent = today.reduce((sum, run) => sum + (run.costUsd ?? 0), 0);
  if (limits.usdPerDay === null || spent < limits.usdPerDay * share) return null;
  const limit = limits.usdPerDay;
  return reachedOn(
    "usdPerDay",
    now,
    (again) =>
      `This Sift has spent ${dollars(spent)} on runs today, and its limit is ${dollars(limit)} a day, so it starts no more today. It starts runs again ${again}.`,
  );
}

/**
 * The limit that refuses one more run caused by this person, or null. An
 * automatic run is refused earlier, at `AUTOMATIC_SHARE` of each limit.
 */
export function limitReached(
  db: Db,
  limits: RunLimits,
  cause: { login: string; trigger: TriageTrigger },
  now: Date,
): LimitReached | null {
  if (
    limits.runsPerDay === null &&
    limits.runsPerPersonPerDay === null &&
    limits.usdPerDay === null
  )
    return null;
  const today = countedRuns(db, dayOf(now).since, now);
  const share = cause.trigger === "automatic" ? AUTOMATIC_SHARE : 1;

  const perDay = limits.runsPerDay;
  if (perDay !== null && today.length >= perDay * share) {
    return reachedOn(
      "runsPerDay",
      now,
      (again) =>
        `This Sift has reached its limit of ${runsADay(perDay)}, so it starts no more today. It starts runs again ${again}.`,
    );
  }
  const money = moneyReached(limits, today, share, now);
  if (money) return money;
  const perPerson = limits.runsPerPersonPerDay;
  const login = cause.login.toLowerCase();
  const own = today.filter((run) => run.login.toLowerCase() === login).length;
  if (perPerson !== null && own >= perPerson * share) {
    return reachedOn(
      "runsPerPersonPerDay",
      now,
      (again) =>
        `You have reached this Sift's limit of ${runsADay(perPerson)} for one person. You can start runs again ${again}.`,
    );
  }
  return null;
}

/**
 * Whether the day's money is spent, for a run that waited in the queue and
 * is about to start. Runs are counted when they are queued, but their cost
 * only when they end, so runs queued together could otherwise all start past
 * the limit.
 */
export function startRefused(
  db: Db,
  limits: RunLimits,
  trigger: TriageTrigger,
  now: Date,
): LimitReached | null {
  if (limits.usdPerDay === null) return null;
  const share = trigger === "automatic" ? AUTOMATIC_SHARE : 1;
  return moneyReached(limits, countedRuns(db, dayOf(now).since, now), share, now);
}
