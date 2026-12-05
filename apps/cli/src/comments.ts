// What a person writes on a pull request: drafts kept in Sift until the review
// is submitted, comments and replies sent at once, resolving threads, Discuss
// on a decision, and the review itself. Writes to GitHub answer with the page
// read again, so it shows what GitHub now holds.

import type {
  DraftComment,
  DraftCommentEdit,
  DraftCommentInput,
  LinePlace,
  PrDetail,
  ReviewInput,
  ThreadInput,
} from "@sift/api-types";
import { writeProblem, type ReviewSubmission } from "@sift/github";
import { commentLines } from "./comment-lines.ts";
import {
  deleteDrafts,
  draftOf,
  draftRows,
  draftsOf,
  fits,
  insertDraft,
  placeLines,
  updateDraft,
} from "./comments-store.ts";
import type { Store } from "./db/open.ts";
import type { pullRequests } from "./db/schema.ts";
import type { CurrentPullRequest, PullRequestDetails } from "./pull-request-detail.ts";
import { readTriage } from "./triage-read.ts";
import {
  decisionOf,
  markReviewed,
  RefusedError,
  storeDiscussion,
  triageToChange,
} from "./review-marks.ts";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const EVENTS = {
  comment: "COMMENT",
  approve: "APPROVE",
  "request-changes": "REQUEST_CHANGES",
} as const;

type StoredPullRequest = typeof pullRequests.$inferSelect;

/** The pull request a write is for. */
export interface PullTarget {
  owner: string;
  name: string;
  number: number;
}

/** Refused when the page that sent a comment showed another head than the current one. */
function sameHead(current: CurrentPullRequest, headSha: string): void {
  if (current.row.headSha !== headSha) {
    throw new RefusedError(
      409,
      "The pull request has new commits since this page was read. Your text is kept; look at the " +
        "current diff and send it again.",
      "head-moved",
    );
  }
}

/** The diff of the head, which a comment on lines needs. */
function filesOf(current: CurrentPullRequest) {
  if (current.files === null) {
    throw new RefusedError(
      502,
      `The diff could not be read, so Sift cannot check the lines. ${current.filesError ?? ""}`.trim(),
    );
  }
  return current.files;
}

function notInDiff(place: { path: string }): never {
  throw new RefusedError(
    400,
    `These lines of ${place.path} are not in the diff. Comments go on lines the diff shows.`,
  );
}

export class Comments {
  readonly #store: Store;
  readonly #details: PullRequestDetails;

  constructor(store: Store, details: PullRequestDetails) {
    this.#store = store;
    this.#details = details;
  }

  // -------------------------------------------------------------------------
  // Drafts: stored in Sift only

  /** Add a comment to this person's review. Its lines must be in the current head's diff. */
  async addDraft(target: PullTarget, input: DraftCommentInput): Promise<DraftComment[]> {
    const { owner, name, number } = target;
    return this.#details.current(owner, name, number, false, async (current) => {
      sameHead(current, input.headSha);
      const lines = placeLines(filesOf(current), input);
      if (lines === null) notInDiff(input);
      const { db } = this.#store;
      const login = current.viewer.login;
      insertDraft(db, {
        pullRequestId: current.row.id,
        userLogin: login,
        place: input,
        headSha: input.headSha,
        body: input.body,
        lines,
      });
      return draftsOf(db, current.row.id, login, {
        headSha: current.row.headSha,
        files: current.files,
      });
    });
  }

  /** Change a draft's text, or move it to lines of the current diff. */
  async editDraft(
    target: PullTarget,
    pr: StoredPullRequest,
    login: string,
    id: number,
    edit: DraftCommentEdit,
  ): Promise<DraftComment[]> {
    const { db } = this.#store;
    const pullRequestId = pr.id;
    const row = draftOf(db, pullRequestId, login, id);
    if (!row) throw new RefusedError(404, "That comment is not in your review any more.");
    const { place } = edit;
    if (place === null) {
      updateDraft(db, id, { body: edit.body, moved: null });
      return this.#drafts(target, pr, login);
    }
    const { owner, name, number } = target;
    return this.#details.current(owner, name, number, false, async (current) => {
      sameHead(current, place.headSha);
      const lines = placeLines(filesOf(current), place);
      if (lines === null) notInDiff(place);
      updateDraft(db, id, {
        body: edit.body,
        moved: { place: placeOf(place), headSha: place.headSha, lines },
      });
      return draftsOf(db, pullRequestId, login, {
        headSha: current.row.headSha,
        files: current.files,
      });
    });
  }

  /** Discard a draft. Discarding one that is gone already is no error. */
  deleteDraft(target: PullTarget, pr: StoredPullRequest, login: string, id: number) {
    const row = draftOf(this.#store.db, pr.id, login, id);
    if (row) deleteDrafts(this.#store.db, [row.id]);
    return this.#drafts(target, pr, login);
  }

  /**
   * The drafts, judged against the diff the page was last read with, or the
   * head Sift last stored: GitHub is not asked.
   */
  #drafts(target: PullTarget, pr: StoredPullRequest, login: string): DraftComment[] {
    const { db } = this.#store;
    const known = this.#details.lastDiff(target.owner, target.name, target.number);
    const triage = known ? null : readTriage(db, pr.id, pr.headSha, login);
    const files = triage?.diff.headSha === pr.headSha ? triage.diff.files : null;
    return draftsOf(db, pr.id, login, known ?? { headSha: pr.headSha, files });
  }

  // -------------------------------------------------------------------------
  // Sent to GitHub at once

  /** A comment on lines, or on a file as a whole, sent as a thread of its own. */
  async addThread(target: PullTarget, input: ThreadInput): Promise<PrDetail> {
    const { owner, name, number } = target;
    const before = await this.#details.current(owner, name, number, false, async (current) => {
      sameHead(current, input.headSha);
      if (commentLines(filesOf(current), input) === null) notInDiff(input);
      const { line, startLine } = input;
      await current.client.addThread(
        { owner, name, number, headSha: input.headSha },
        {
          path: input.path,
          side: input.side,
          line,
          startLine: line !== null && startLine !== null && startLine < line ? startLine : null,
        },
        input.body,
      );
      return current.pr;
    });
    return this.#details.afterWrite(owner, name, number, before);
  }

  async reply(target: PullTarget, threadId: string, body: string): Promise<PrDetail> {
    return this.#onThread(target, threadId, (current) =>
      current.client.replyToThread(threadId, body),
    );
  }

  async setResolved(target: PullTarget, threadId: string, resolved: boolean): Promise<PrDetail> {
    return this.#onThread(target, threadId, (current) =>
      current.client.setThreadResolved(threadId, resolved),
    );
  }

  async #onThread(
    target: PullTarget,
    threadId: string,
    write: (current: CurrentPullRequest) => Promise<void>,
  ): Promise<PrDetail> {
    const { owner, name, number } = target;
    const before = await this.#details.current(owner, name, number, false, async (current) => {
      // Only threads of this pull request, so a route cannot reach another one.
      if (!current.pr.threads.some((thread) => thread.id === threadId)) {
        throw new RefusedError(404, "This pull request has no such thread. Reload the page.");
      }
      await write(current);
      return current.pr;
    });
    return this.#details.afterWrite(owner, name, number, before);
  }

  /** A comment on the pull request as a whole. */
  async addComment(target: PullTarget, body: string): Promise<PrDetail> {
    const { owner, name, number } = target;
    const before = await this.#details.current(owner, name, number, false, async (current) => {
      await current.client.addComment(current.pr.snapshot.nodeId, body);
      return current.pr;
    });
    return this.#details.afterWrite(owner, name, number, before);
  }

  /**
   * Open a thread on a decision's primary anchor and answer it with "discuss".
   * The anchor's lines are of the triaged diff, so it has to be of the current head.
   */
  async discuss(
    target: PullTarget,
    triageId: number,
    decisionId: string,
    body: string,
  ): Promise<PrDetail> {
    const { owner, name, number } = target;
    const { db } = this.#store;
    const sent = await this.#details.current(owner, name, number, false, async (current) => {
      const { row, viewer, pr } = current;
      if (same(row.author.login, viewer.login)) {
        throw new RefusedError(
          403,
          "You opened this pull request; reviewers discuss its decisions.",
        );
      }
      const triage = triageToChange(db, row, triageId);
      if (triage.headSha !== row.headSha) {
        throw new RefusedError(
          409,
          "This decision's lines are of an older commit than the pull request's head. Run the " +
            "triage again, or comment on the current diff.",
          "head-moved",
        );
      }
      const anchor = decisionOf(triage, decisionId).anchors[0];
      if (!anchor) throw new RefusedError(404, "This decision has no lines to discuss.");
      const commentId = await current.client.addThread(
        { owner, name, number, headSha: row.headSha },
        {
          path: anchor.path,
          side: anchor.side,
          line: anchor.endLine,
          startLine: anchor.startLine < anchor.endLine ? anchor.startLine : null,
        },
        body,
      );
      // Stored at once: the thread is on GitHub whatever happens next.
      storeDiscussion(db, { pr: row, triage, decisionId, login: viewer.login, threadId: null });
      return { pr, triage, row, login: viewer.login, commentId };
    });
    const page = await this.#details.afterWrite(owner, name, number, sent.pr);
    // GitHub names the new comment, not its thread; the thread is the one it starts.
    const thread = page.threads.find((one) => one.comments[0]?.id === sent.commentId);
    if (!thread) return page;
    storeDiscussion(db, {
      pr: sent.row,
      triage: sent.triage,
      decisionId,
      login: sent.login,
      threadId: thread.id,
    });
    const responses = page.triage?.id === triageId ? page.triage.responses : null;
    if (!page.triage || !responses) return page;
    return {
      ...page,
      triage: {
        ...page.triage,
        responses: responses.map((response) =>
          response.decisionId === decisionId && response.answer === "discuss"
            ? { ...response, githubThreadId: thread.id }
            : response,
        ),
      },
    };
  }

  // -------------------------------------------------------------------------
  // The review

  /**
   * Submit the review with every draft. Drafts written on an older head go
   * when their lines are the same now; any other stops the review, so that
   * nothing lands on a line the person did not see.
   */
  async submitReview(target: PullTarget, input: ReviewInput): Promise<PrDetail> {
    const { owner, name, number } = target;
    const { db } = this.#store;
    const before = await this.#details.current(owner, name, number, true, async (current) => {
      const { pr, row, viewer } = current;
      if (pr.pendingReview) throw writeProblem("pending-review");
      sameHead(current, input.headSha);
      if (input.event !== "comment" && same(row.author.login, viewer.login)) {
        throw writeProblem("own-pull-request");
      }
      const rows = draftRows(db, row.id, viewer.login);
      // GitHub refuses a comment or a request for changes with nothing in it.
      if (input.event !== "approve" && rows.length === 0 && input.body.trim() === "") {
        throw new RefusedError(400, "Write what you think, or add comments to the review first.");
      }
      const head = { headSha: row.headSha, files: current.files };
      const moved = rows.filter((one) => !fits(one, head));
      if (moved.length > 0) {
        throw new RefusedError(
          409,
          `${plural(moved.length, "comment")} of your review ${moved.length === 1 ? "is" : "are"} on ` +
            "lines that changed since you wrote them. Move or discard them, then submit.",
          "drafts-outdated",
        );
      }
      const review: ReviewSubmission = {
        commitOid: row.headSha,
        event: EVENTS[input.event],
        body: input.body,
        threads: rows.map((one) => ({
          path: one.path,
          side: one.side,
          line: one.line,
          startLine: one.startLine,
          body: one.body,
        })),
      };
      await current.client.submitReview(pr.snapshot.nodeId, review);
      // Only once GitHub took the review: one it refused keeps its drafts.
      deleteDrafts(
        db,
        rows.map((one) => one.id),
      );
      markReviewed(db, row.id, viewer.login, row.headSha);
      return pr;
    });
    return this.#details.afterWrite(owner, name, number, before);
  }
}

function placeOf({ path, side, line, startLine }: LinePlace): LinePlace {
  return { path, side, line, startLine };
}
