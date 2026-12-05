// Review comments a person writes in Sift before submitting them with a
// review. They stay in Sift until then (docs/architecture.md, section 11).

import type { DraftComment, LinePlace } from "@sift/api-types";
import type { DiffFile } from "@sift/diff";
import { and, eq, inArray } from "drizzle-orm";
import { commentLines, keptLines, sameLines } from "./comment-lines.ts";
import type { Db } from "./db/open.ts";
import { draftComments } from "./db/schema.ts";

type DraftRow = typeof draftComments.$inferSelect;

/** The pull request's head and the diff of it; `files` null when it is not known. */
export interface HeadDiff {
  headSha: string;
  files: readonly DiffFile[] | null;
}

/**
 * Whether a draft can be sent at this head: written on it, or written on an
 * older one with the same lines at the same numbers now.
 */
export function fits(row: DraftRow, head: HeadDiff): boolean {
  if (row.headSha === head.headSha) return true;
  return head.files !== null && sameLines(commentLines(head.files, row), row.lines);
}

function rowsOf(db: Db, pullRequestId: number, userLogin: string): DraftRow[] {
  return db
    .select()
    .from(draftComments)
    .where(
      and(eq(draftComments.pullRequestId, pullRequestId), eq(draftComments.userLogin, userLogin)),
    )
    .orderBy(draftComments.id)
    .all();
}

/** This person's drafts on a pull request, oldest first. */
export function draftsOf(
  db: Db,
  pullRequestId: number,
  userLogin: string,
  head: HeadDiff,
): DraftComment[] {
  return rowsOf(db, pullRequestId, userLogin).map((row) => ({
    id: row.id,
    path: row.path,
    side: row.side,
    line: row.line,
    startLine: row.startLine,
    body: row.body,
    headSha: row.headSha,
    inReplyToThreadId: row.inReplyToThreadId,
    outdated: !fits(row, head),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/** This person's drafts as stored, to send with a review. */
export const draftRows = rowsOf;

/** A place's lines in the diff, as stored with a draft; null when the diff does not show them. */
export function placeLines(files: readonly DiffFile[], place: LinePlace) {
  const lines = commentLines(files, place);
  return lines === null || lines.length === 0 ? null : keptLines(lines);
}

export function insertDraft(
  db: Db,
  draft: {
    pullRequestId: number;
    userLogin: string;
    place: LinePlace;
    headSha: string;
    body: string;
    lines: DraftRow["lines"];
  },
): void {
  const { place } = draft;
  db.insert(draftComments)
    .values({
      pullRequestId: draft.pullRequestId,
      userLogin: draft.userLogin,
      headSha: draft.headSha,
      path: place.path,
      side: place.side,
      line: place.line,
      startLine: startOf(place),
      body: draft.body,
      lines: draft.lines,
    })
    .run();
}

/** One of this person's drafts; undefined when there is no such draft of theirs. */
export function draftOf(
  db: Db,
  pullRequestId: number,
  userLogin: string,
  id: number,
): DraftRow | undefined {
  return db
    .select()
    .from(draftComments)
    .where(
      and(
        eq(draftComments.id, id),
        eq(draftComments.pullRequestId, pullRequestId),
        eq(draftComments.userLogin, userLogin),
      ),
    )
    .get();
}

export function updateDraft(
  db: Db,
  id: number,
  change: {
    body: string;
    moved: { place: LinePlace; headSha: string; lines: DraftRow["lines"] } | null;
  },
): void {
  const { moved } = change;
  db.update(draftComments)
    .set({
      body: change.body,
      ...(moved && {
        path: moved.place.path,
        side: moved.place.side,
        line: moved.place.line,
        startLine: startOf(moved.place),
        headSha: moved.headSha,
        lines: moved.lines,
      }),
    })
    .where(eq(draftComments.id, id))
    .run();
}

export function deleteDrafts(db: Db, ids: readonly number[]): void {
  if (ids.length > 0) db.delete(draftComments).where(inArray(draftComments.id, ids)).run();
}

/** A range of one line is one line. */
const startOf = (place: LinePlace) =>
  place.startLine !== null && place.startLine < place.line ? place.startLine : null;
