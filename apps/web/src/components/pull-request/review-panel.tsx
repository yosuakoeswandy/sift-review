// "Review changes": the person's pending comments, the review's text and
// verdict, and submitting it to GitHub with every comment at once.

import type { DraftComment, PrDetail, ReviewEvent } from "@sift/api-types";
import { ExternalLink, MoveRight, Trash2 } from "lucide-react";
import { useState } from "react";
import { FilesLink, type PrParams } from "@/components/pull-request/files-link";
import { actionProps } from "@/components/pull-request/not-yet";
import { Notice, WriteError } from "@/components/problem";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { deleteKey, REVIEW_KEY, useCommentState, useComments } from "@/lib/comments";
import { plural } from "@/lib/format";
import { rangeText } from "@/lib/pr-view";
import { cn } from "@/lib/utils";

const EVENTS: { value: ReviewEvent; label: string; help: string }[] = [
  { value: "comment", label: "Comment", help: "Feedback without approving." },
  { value: "approve", label: "Approve", help: "The changes can be merged." },
  { value: "request-changes", label: "Request changes", help: "Feedback that must be addressed." },
];

/** The person's pending review on GitHub, which stops what GitHub refuses meanwhile. */
export function PendingReviewNotice({ pr, extra }: { pr: PrDetail; extra?: string }) {
  const pending = useComments()?.limits.pending;
  if (!pr.pendingReview || !pending) return null;
  return (
    <Notice>
      {pending}
      {extra && ` ${extra}`}{" "}
      <a
        href={pr.pendingReview.url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 font-medium underline underline-offset-[3px]"
      >
        Your pending review on GitHub
        <ExternalLink aria-hidden="true" className="size-3" />
      </a>
    </Notice>
  );
}

export function ReviewButton({ pr, params }: { pr: PrDetail; params: PrParams }) {
  const comments = useComments();
  const [open, setOpen] = useState(false);
  const pending = pr.drafts.length;
  if (!comments) {
    return (
      <Button size="sm" {...actionProps(undefined)}>
        Review changes
      </Button>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" aria-haspopup="dialog">
          Review changes
          {pending > 0 && (
            <span className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-background/25 px-1.5 text-xs tabular-nums">
              <span className="sr-only">, </span>
              {pending}
              <span className="sr-only"> pending</span>
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        role="dialog"
        aria-label="Finish your review"
        className="flex w-[min(480px,calc(100vw-32px))] flex-col gap-3 p-3"
      >
        <ReviewPanel pr={pr} params={params} onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function ReviewPanel({
  pr,
  params,
  onDone,
}: {
  pr: PrDetail;
  params: PrParams;
  onDone: () => void;
}) {
  const comments = useComments();
  const text = useCommentState((state) => state.texts.get(REVIEW_KEY) ?? "");
  const busy = useCommentState((state) => state.busy.has(REVIEW_KEY));
  const error = useCommentState((state) => state.errors.get(REVIEW_KEY) ?? null);
  const [event, setEvent] = useState<ReviewEvent>("comment");
  if (!comments) return null;
  const { actions, limits } = comments;
  const outdated = pr.drafts.filter((draft) => draft.outdated);
  const ready = pr.drafts.length - outdated.length;
  const blocked =
    limits.pending ??
    (outdated.length > 0 ? "Move or discard the comments on lines that changed first." : null) ??
    (event !== "comment" ? limits.approve : null) ??
    (event !== "approve" && ready === 0 && text.trim() === ""
      ? "Write what you think, or add comments to the review first."
      : null);

  const submit = async () => {
    if (await actions.submitReview(event)) onDone();
  };
  const props = actionProps(
    blocked === null && !busy ? () => void submit() : undefined,
    blocked ?? "Sending…",
  );

  return (
    <>
      <h2 className="m-0 text-[15px] font-semibold tracking-[-0.01em]">Finish your review</h2>
      <PendingReviewNotice pr={pr} />
      <p className="m-0 text-[13px] text-muted-foreground">
        {ready === 0
          ? "No comments on lines in this review."
          : `${plural(ready, "comment")} on lines will be sent with it.`}
      </p>
      {outdated.length > 0 && <Outdated drafts={outdated} params={params} onMove={onDone} />}
      <textarea
        aria-label="Review summary"
        placeholder="Leave a comment"
        rows={4}
        value={text}
        className="min-h-[88px] w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-[13px] leading-5"
        onChange={(change) => actions.setText(REVIEW_KEY, change.target.value)}
      />
      <fieldset className="m-0 flex flex-col gap-1.5 border-0 p-0">
        <legend className="sr-only">Your verdict</legend>
        {EVENTS.map((one) => {
          const unavailable = one.value === "comment" ? null : limits.approve;
          return (
            <label
              key={one.value}
              className={cn(
                "flex cursor-pointer items-start gap-2 text-[13px]",
                unavailable && "cursor-not-allowed opacity-60",
              )}
              title={unavailable ?? undefined}
            >
              <input
                type="radio"
                name="review-event"
                value={one.value}
                checked={event === one.value}
                disabled={unavailable !== null}
                onChange={() => setEvent(one.value)}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">{one.label}</span>{" "}
                <span className="text-muted-foreground">{unavailable ?? one.help}</span>
              </span>
            </label>
          );
        })}
      </fieldset>
      {error !== null && <WriteError>The review was not submitted. {error}</WriteError>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {blocked !== null && (
          <span className="mr-auto min-w-0 flex-[1_1_200px] text-xs text-muted-foreground">
            {blocked}
          </span>
        )}
        <Button type="button" size="sm" {...props}>
          Submit review
        </Button>
      </div>
    </>
  );
}

/** Pending comments whose lines changed since they were written. */
function Outdated({
  drafts,
  params,
  onMove,
}: {
  drafts: readonly DraftComment[];
  params: PrParams;
  onMove: () => void;
}) {
  const comments = useComments();
  const deleting = useCommentState((state) => state.busy);
  const errors = useCommentState((state) => state.errors);
  if (!comments) return null;
  return (
    <section
      aria-label="Comments on lines that changed"
      className="flex flex-col gap-2 rounded-md border border-warn/50 bg-warn-bg p-2.5"
    >
      <p className="m-0 text-[13px] text-warn">
        New commits changed the lines of {plural(drafts.length, "comment")}. Move{" "}
        {drafts.length === 1 ? "it" : "them"} to a line of the current diff, or discard{" "}
        {drafts.length === 1 ? "it" : "them"}, before you submit.
      </p>
      {drafts.map((draft) => {
        const place = rangeText(draft.side, draft.startLine ?? draft.line, draft.line);
        const error = errors.get(deleteKey(draft.id));
        return (
          <article
            key={draft.id}
            aria-label={`Your comment on ${draft.path}, ${place}`}
            className="flex flex-col gap-1 rounded-md bg-background p-2 text-[13px]"
          >
            <span className="font-mono text-xs [overflow-wrap:anywhere] text-muted-foreground">
              {draft.path} · {place}
            </span>
            <p className="m-0 line-clamp-3 whitespace-pre-wrap [overflow-wrap:anywhere]">
              {draft.body}
            </p>
            <div className="flex flex-wrap gap-1.5">
              <Button variant="outline" size="sm" className="h-7 px-2 text-[12.5px]" asChild>
                <FilesLink
                  params={params}
                  target={{ path: draft.path, line: null }}
                  onClick={() => {
                    comments.actions.startMove(draft.id);
                    onMove();
                  }}
                >
                  <MoveRight aria-hidden="true" className="size-3.5" />
                  Move
                </FilesLink>
              </Button>
              <Button
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[12.5px]"
                disabled={deleting.has(deleteKey(draft.id))}
                onClick={() => comments.actions.deleteDraft(draft.id)}
              >
                <Trash2 aria-hidden="true" className="size-3.5" />
                Discard
              </Button>
            </div>
            {error && <WriteError>Not discarded. {error}</WriteError>}
          </article>
        );
      })}
    </section>
  );
}
