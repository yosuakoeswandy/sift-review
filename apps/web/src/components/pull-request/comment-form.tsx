// Writing a comment: the form, the person's pending comments in place, and
// what goes under a line of the diff.

import type { DiffLine, DiffSide, DraftComment } from "@sift/api-types";
import { MessageSquarePlus, Pencil, Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { Markdown } from "@/components/markdown";
import { actionProps } from "@/components/pull-request/not-yet";
import { WriteError } from "@/components/problem";
import { BADGE } from "@/components/signals";
import { Button } from "@/components/ui/button";
import {
  deleteKey,
  formKey,
  lineKey,
  useCommentState,
  useComments,
  type FormTarget,
} from "@/lib/comments";
import { rangeText } from "@/lib/pr-view";
import { cn } from "@/lib/utils";

const BOX =
  "sticky left-0 mx-3 my-2 w-[calc(100cqi-24px)] max-w-[760px] rounded-lg border bg-background font-sans text-sm leading-[1.45]";

export interface FormButton {
  label: string;
  /** Why it cannot be used; null when it can. */
  unavailable?: string | null;
}

/**
 * A text box with Write and Preview, and the buttons that send it. What is
 * typed is kept in the page's comment store, so it outlives this component.
 */
export function CommentForm({
  target,
  label,
  base,
  single,
  review,
  className,
  autoFocus = true,
}: {
  target: FormTarget;
  /** What the comment is on, for the text box's name. */
  label: string;
  /** The pull request on GitHub, for links in the preview. */
  base: string;
  /** Sends it at once. */
  single?: FormButton;
  /** Adds it to the review. */
  review?: FormButton;
  className?: string;
  /** A form the person opened takes the keyboard; one that is always there does not. */
  autoFocus?: boolean;
}) {
  const comments = useComments();
  const key = formKey(target);
  const text = useCommentState((state) => state.texts.get(key) ?? "");
  const busy = useCommentState((state) => state.busy.has(key));
  const error = useCommentState((state) => state.errors.get(key) ?? null);
  const [preview, setPreview] = useState(false);
  const id = useId();
  if (!comments) return null;
  const { actions } = comments;
  const empty = text.trim() === "";
  const primary = review && !review.unavailable ? "review" : "single";

  const button = (how: "single" | "review", spec: FormButton, main: boolean) => {
    const reason = spec.unavailable ?? (empty ? "Write something first" : null);
    const { className: extra, ...props } = {
      className: "",
      ...actionProps(
        reason === null && !busy ? () => actions.send(target, how) : undefined,
        reason ?? "Sending…",
      ),
    };
    return (
      <Button
        type="button"
        size="sm"
        variant={main ? "default" : "outline"}
        className={cn("h-8", extra)}
        {...props}
      >
        {spec.label}
      </Button>
    );
  };

  return (
    <div
      role="group"
      aria-label={label}
      aria-busy={busy || undefined}
      data-comment-form={key}
      className={cn("flex flex-col gap-2 p-2.5", className)}
    >
      <div role="group" aria-label="Write or preview" className="flex gap-1">
        {(["Write", "Preview"] as const).map((tab) => (
          <button
            key={tab}
            type="button"
            aria-pressed={(tab === "Preview") === preview}
            className="h-7 cursor-pointer rounded-md px-2.5 text-[13px] font-medium text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
            onClick={() => setPreview(tab === "Preview")}
          >
            {tab}
          </button>
        ))}
      </div>
      {preview ? (
        <div className="min-h-[88px] rounded-md border px-3 py-2">
          {empty ? (
            <p className="m-0 text-[13px] text-muted-foreground">Nothing to preview.</p>
          ) : (
            <Markdown text={text} base={base} />
          )}
        </div>
      ) : (
        <textarea
          id={id}
          aria-label={`Comment on ${label}`}
          // A new form takes the keyboard, as GitHub's does.
          autoFocus={autoFocus}
          value={text}
          placeholder="Leave a comment"
          rows={4}
          className="min-h-[88px] w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-[13px] leading-5"
          onChange={(event) => actions.setText(key, event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !empty) {
              event.preventDefault();
              const spec = primary === "review" ? review : single;
              if (spec && !spec.unavailable && !busy) actions.send(target, primary);
            }
            if (event.key === "Escape" && empty) actions.close(key);
          }}
        />
      )}
      {error !== null && <WriteError>Not sent. {error} Your text is kept.</WriteError>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {(single?.unavailable || review?.unavailable) && (
          <span className="mr-auto min-w-0 flex-[1_1_200px] text-xs text-muted-foreground">
            {single?.unavailable ?? review?.unavailable}
          </span>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="h-8"
          disabled={busy}
          onClick={() => actions.close(key)}
        >
          Cancel
        </Button>
        {single && button("single", single, !review || primary === "single")}
        {review && button("review", review, primary === "review")}
      </div>
    </div>
  );
}

/** One of the person's comments that waits for the review. */
export function DraftCard({ draft, base }: { draft: DraftComment; base: string }) {
  const comments = useComments();
  const editing = useCommentState((state) =>
    state.forms.has(formKey({ kind: "draft", draftId: draft.id })),
  );
  const deleting = useCommentState((state) => state.busy.has(deleteKey(draft.id)));
  const error = useCommentState((state) => state.errors.get(deleteKey(draft.id)) ?? null);
  const place = rangeText(draft.side, draft.startLine ?? draft.line, draft.line);
  return (
    <article
      aria-label={`Your pending comment on ${draft.path}, ${place}`}
      data-draft={draft.id}
      className={BOX}
    >
      <p className="m-0 flex flex-wrap items-center gap-1.5 border-b px-2.5 py-1.5 text-[13px] text-muted-foreground">
        <span className="font-medium text-foreground">You</span>
        {draft.startLine !== null && <span>on {place}</span>}
        <span className={cn(BADGE, "border-warn/50 text-warn")}>Pending</span>
        <span className="flex-1" />
        {comments && !editing && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[12.5px]"
              onClick={() =>
                comments.actions.open({ kind: "draft", draftId: draft.id }, draft.body)
              }
            >
              <Pencil aria-hidden="true" className="size-3.5" />
              Edit
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[12.5px]"
              disabled={deleting}
              onClick={() => comments.actions.deleteDraft(draft.id)}
            >
              <Trash2 aria-hidden="true" className="size-3.5" />
              Delete
            </Button>
          </>
        )}
      </p>
      {editing ? (
        <CommentForm
          target={{ kind: "draft", draftId: draft.id }}
          label={`your pending comment on ${place}`}
          base={base}
          single={{ label: "Save" }}
        />
      ) : (
        <Markdown text={draft.body} base={base} className="px-3 py-2" />
      )}
      {error !== null && (
        <div className="px-3 pb-2">
          <WriteError>Not deleted. {error}</WriteError>
        </div>
      )}
    </article>
  );
}

/** The person's pending comments under a line, and the forms open on it. */
export function LineComments({
  path,
  line,
  drafts,
  base,
}: {
  path: string;
  line: DiffLine;
  drafts?: readonly DraftComment[];
  base: string;
}) {
  const comments = useComments();
  const forms = useCommentState((state) => state.forms);
  const sides: [DiffSide, number | null][] = [
    ["RIGHT", line.newLine],
    ["LEFT", line.kind === "del" ? line.oldLine : null],
  ];
  const open = sides.flatMap(([side, number]) => {
    const target = number === null ? undefined : forms.get(lineKey(path, side, number));
    return target?.kind === "line" ? [target] : [];
  });
  if (open.length === 0 && !drafts?.length) return null;
  const single = comments?.limits.single ?? null;
  return (
    <>
      {drafts?.map((draft) => (
        <DraftCard key={draft.id} draft={draft} base={base} />
      ))}
      {open.map((target) => {
        const { place } = target;
        const where = `${path}, ${rangeText(place.side, place.startLine ?? place.line, place.line)}`;
        return (
          <div key={formKey(target)} className={BOX}>
            <p className="m-0 border-b px-2.5 py-1.5 text-[13px] text-muted-foreground">
              {target.moving === null ? "Comment on " : "Move your comment to "}
              <span className="font-mono text-xs [overflow-wrap:anywhere]">{where}</span>
            </p>
            <CommentForm
              target={target}
              label={where}
              base={base}
              single={
                target.moving === null
                  ? { label: "Add single comment", unavailable: single }
                  : undefined
              }
              // A draft can be added while GitHub holds a pending review; only submitting waits.
              review={{ label: target.moving === null ? "Add to review" : "Move here" }}
            />
          </div>
        );
      })}
    </>
  );
}

/** The control in a file's header for a comment on the file as a whole. */
export function FileCommentButton({
  path,
  unavailable,
}: {
  path: string;
  unavailable: string | null;
}) {
  const comments = useComments();
  const open = useCommentState((state) => state.forms.has(formKey({ kind: "file", path })));
  const reason = unavailable ?? comments?.limits.single ?? null;
  const handler =
    comments && reason === null ? () => comments.actions.open({ kind: "file", path }) : undefined;
  const { className, ...props } = { className: "", ...actionProps(handler, reason ?? undefined) };
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      className={cn("size-7", className)}
      aria-label={`Comment on ${path}`}
      aria-expanded={open}
      title={handler ? `Comment on ${path} as a whole` : props.title}
      {...props}
    >
      <MessageSquarePlus aria-hidden="true" className="size-3.5" />
    </Button>
  );
}

/** The form of a comment on a file as a whole, under the file's header. */
export function FileCommentForm({ path, base }: { path: string; base: string }) {
  const open = useCommentState((state) => state.forms.has(formKey({ kind: "file", path })));
  const limits = useComments()?.limits;
  if (!open) return null;
  return (
    <div className="border-t bg-muted/25">
      <p className="m-0 px-2.5 pt-2 text-[13px] text-muted-foreground">
        Comment on <span className="font-mono text-xs [overflow-wrap:anywhere]">{path}</span> as a
        whole, sent at once
      </p>
      <CommentForm
        target={{ kind: "file", path }}
        label={`${path} as a whole`}
        base={base}
        single={{ label: "Comment", unavailable: limits?.single ?? null }}
      />
    </div>
  );
}

/** The box for a comment on the pull request as a whole, at the end of the conversation. */
export function NewComment({ base }: { base: string }) {
  const comments = useComments();
  if (!comments) return null;
  return (
    <section aria-label="Add a comment" className="rounded-lg border bg-card">
      <CommentForm
        target={{ kind: "overview" }}
        label="the pull request"
        base={base}
        single={{ label: "Comment" }}
        autoFocus={false}
      />
    </section>
  );
}
