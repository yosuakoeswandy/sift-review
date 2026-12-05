// What a person records in Sift while reviewing: answers to decisions, the
// walkthrough steps they have been through, and the last commit they reviewed.
// None of it goes to GitHub (docs/architecture.md, section 11).

import type {
  ApiErrorCode,
  Decision,
  DecisionResponse,
  DecisionResponseInput,
  Triage,
} from "@sift/api-types";
import { and, eq } from "drizzle-orm";
import type { Db } from "./db/open.ts";
import { decisionResponses, type pullRequests, reviewMarks, type triages } from "./db/schema.ts";
import { marksOf, responsesFor, shownTriage } from "./triage-read.ts";

type PullRequestRow = typeof pullRequests.$inferSelect;
type TriageRow = typeof triages.$inferSelect;

/** A change Sift does not make, with the HTTP status that says why. */
export class RefusedError extends Error {
  override name = "RefusedError";
  readonly status: 400 | 403 | 404 | 409 | 502;
  /** Set when the page can do something about it, such as reading the pull request again. */
  readonly code: ApiErrorCode | null;

  constructor(
    status: 400 | 403 | 404 | 409 | 502,
    message: string,
    code: ApiErrorCode | null = null,
  ) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The triage a change is for. It has to be the one the page shows, or the ids may mean something else. */
export function triageToChange(db: Db, pr: PullRequestRow, triageId: number): TriageRow {
  const shown = shownTriage(db, pr.id, pr.headSha);
  if (!shown) throw new RefusedError(404, "This pull request has no triage.");
  if (shown.id !== triageId) {
    throw new RefusedError(
      409,
      "Sift has another triage of this pull request now. Reload the page to see it.",
    );
  }
  return shown;
}

/**
 * Set or withdraw one answer. The author confirms decisions found in the code
 * as intended; anyone else agrees with a decision.
 * @returns this person's answers for the triage, as now stored
 */
export function setResponse(
  db: Db,
  change: {
    pr: PullRequestRow;
    triageId: number;
    decisionId: string;
    login: string;
    input: DecisionResponseInput;
  },
): DecisionResponse[] {
  const { pr, decisionId, login, input } = change;
  const triage = triageToChange(db, pr, change.triageId);
  const decision = decisionOf(triage, decisionId);

  const isAuthor = same(pr.author.login, login);
  if (isAuthor && input.role !== "author") {
    throw new RefusedError(
      403,
      "You opened this pull request, so you confirm its decisions rather than review them.",
    );
  }
  if (!isAuthor && input.role !== "reviewer") {
    throw new RefusedError(403, "Only the author of the pull request confirms a decision.");
  }
  if (input.answer !== null && input.role === "author") {
    if (decision.source === "description") {
      throw new RefusedError(
        400,
        "This decision is stated in the description, so there is nothing to confirm.",
      );
    }
    if (input.answer !== "confirmed-intended") {
      throw new RefusedError(400, "The author's answer is confirmed-intended.");
    }
  }
  if (input.answer !== null && input.role === "reviewer") {
    if (input.answer === "discuss") {
      throw new RefusedError(400, "Discuss opens a thread on GitHub: send its comment first.");
    }
    if (input.answer !== "agree") throw new RefusedError(400, "A reviewer's answer is agree.");
  }

  store(db, { pr, triage, decisionId, login, role: input.role, answer: input.answer });
  return responsesFor(db, triage, login);
}

/** The decision of a triage; refused when there is none with this id. */
export function decisionOf(triage: TriageRow, decisionId: string): Decision {
  const { decisions } = JSON.parse(triage.content) as Triage;
  const decision = decisions.find((one) => one.id === decisionId);
  if (!decision) throw new RefusedError(404, `This triage has no decision ${decisionId}.`);
  return decision;
}

/**
 * Store a reviewer's "discuss", after its thread was opened on GitHub.
 * @param threadId the thread; null when it could not be found after it was opened
 */
export function storeDiscussion(
  db: Db,
  change: {
    pr: PullRequestRow;
    triage: TriageRow;
    decisionId: string;
    login: string;
    threadId: string | null;
  },
): void {
  const { pr, triage, decisionId, login, threadId } = change;
  store(db, { pr, triage, decisionId, login, role: "reviewer", answer: "discuss", threadId });
}

function store(
  db: Db,
  change: {
    pr: PullRequestRow;
    triage: TriageRow;
    decisionId: string;
    login: string;
    role: DecisionResponse["role"];
    answer: DecisionResponse["answer"] | null;
    threadId?: string | null;
  },
): void {
  const { pr, triage, decisionId, login, threadId = null } = change;
  const input = { role: change.role, answer: change.answer };
  const key = and(
    eq(decisionResponses.pullRequestId, pr.id),
    eq(decisionResponses.triageId, triage.id),
    eq(decisionResponses.decisionId, decisionId),
    eq(decisionResponses.role, input.role),
    eq(decisionResponses.userLogin, login),
  );
  if (input.answer === null) {
    db.delete(decisionResponses).where(key).run();
  } else {
    db.insert(decisionResponses)
      .values({
        pullRequestId: pr.id,
        headSha: triage.headSha,
        triageId: triage.id,
        decisionId,
        role: input.role,
        answer: input.answer,
        githubThreadId: threadId,
        userLogin: login,
      })
      .onConflictDoUpdate({
        target: [
          decisionResponses.pullRequestId,
          decisionResponses.triageId,
          decisionResponses.decisionId,
          decisionResponses.role,
          decisionResponses.userLogin,
        ],
        set: {
          answer: input.answer,
          headSha: triage.headSha,
          githubThreadId: threadId,
          updatedAt: new Date(),
        },
      })
      .run();
  }
}

/**
 * Mark a walkthrough step as viewed, or unmark it. Marks belong to one
 * triage: the first mark on a new triage starts a new list.
 * @returns the ids of the steps of the triage this person has marked
 */
export function setStepViewed(
  db: Db,
  change: { pr: PullRequestRow; triageId: number; stepId: string; login: string; viewed: boolean },
): string[] {
  const { pr, stepId, login, viewed } = change;
  const triage = triageToChange(db, pr, change.triageId);
  const { walkthrough } = JSON.parse(triage.content) as Triage;
  const steps = walkthrough?.flows.flatMap((flow) => flow.steps.map((step) => step.id)) ?? [];
  if (!steps.includes(stepId)) {
    throw new RefusedError(404, `This triage's walkthrough has no step ${stepId}.`);
  }
  const marks = marksOf(db, pr.id, login);
  const before = marks?.viewedStepsTriageId === triage.id ? marks.viewedSteps : [];
  const marked = new Set(before);
  if (viewed) marked.add(stepId);
  else marked.delete(stepId);
  // In the walkthrough's order, whatever order they were ticked in.
  const viewedSteps = steps.filter((id) => marked.has(id));
  const set = { viewedSteps, viewedStepsTriageId: triage.id };
  db.insert(reviewMarks)
    .values({ pullRequestId: pr.id, userLogin: login, ...set })
    .onConflictDoUpdate({
      target: [reviewMarks.pullRequestId, reviewMarks.userLogin],
      set: { ...set, updatedAt: new Date() },
    })
    .run();
  return viewedSteps;
}

/**
 * Remember the head commit at which this person submitted a review of the
 * pull request. Nothing else in the marks changes.
 */
export function markReviewed(db: Db, pullRequestId: number, login: string, headSha: string): void {
  db.insert(reviewMarks)
    .values({ pullRequestId, userLogin: login, lastReviewedSha: headSha })
    .onConflictDoUpdate({
      target: [reviewMarks.pullRequestId, reviewMarks.userLogin],
      set: { lastReviewedSha: headSha, updatedAt: new Date() },
    })
    .run();
}
