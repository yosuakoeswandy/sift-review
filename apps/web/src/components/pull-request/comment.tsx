// Comments and review threads from GitHub.

import type { PrComment, ReviewThread } from "@sift/api-types";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, MessageSquare } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { Markdown } from "@/components/markdown";
import { CommentForm } from "@/components/pull-request/comment-form";
import { FilesLink, type PrParams } from "@/components/pull-request/files-link";
import { actionProps } from "@/components/pull-request/not-yet";
import { WriteError } from "@/components/problem";
import { BADGE } from "@/components/signals";
import { Button } from "@/components/ui/button";
import { formKey, resolveKey, useCommentState, useComments } from "@/lib/comments";
import { plural, relativeTime } from "@/lib/format";
import { threadPlace } from "@/lib/pr-view";
import { sessionQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";

const REVIEWS = {
  approved: "approved",
  "changes-requested": "requested changes",
  commented: "reviewed",
  dismissed: "reviewed (dismissed)",
};

export function CommentHeader({
  comment: { author, createdAt, review, url },
  className,
}: {
  comment: PrComment;
  className?: string;
}) {
  return (
    <p
      className={cn(
        "m-0 flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground",
        className,
      )}
    >
      {author && <Avatar user={author} />}
      <span className="font-medium text-foreground">{author?.login ?? "ghost"}</span>
      {review ? REVIEWS[review] : "commented"}{" "}
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        title={new Date(createdAt).toLocaleString()}
        className="hover:underline"
      >
        {relativeTime(createdAt)}
      </a>
    </p>
  );
}

/** A comment on the pull request as a whole, or the text of a review. */
export function CommentCard({ comment, base }: { comment: PrComment; base: string }) {
  return (
    <article className="rounded-lg border bg-card">
      <CommentHeader comment={comment} className="border-b px-4 py-2.5" />
      <Markdown text={comment.body} base={base} className="px-4 py-3" />
    </article>
  );
}

/** The comments of a review thread, the place to reply, and resolving it. */
export function ThreadBody({ thread, base }: { thread: ReviewThread; base: string }) {
  const comments = useComments();
  const target = { kind: "reply", threadId: thread.id } as const;
  const replying = useCommentState((state) => state.forms.has(formKey(target)));
  const resolving = useCommentState((state) => state.busy.has(resolveKey(thread.id)));
  const resolveError = useCommentState((state) => state.errors.get(resolveKey(thread.id)) ?? null);
  const single = comments?.limits.pending ?? null;
  const reply = actionProps(
    comments && single === null ? () => comments.actions.open(target) : undefined,
    single ?? undefined,
    "h-8 min-w-0 flex-[1_1_200px] cursor-text rounded-md border border-input bg-background px-3 text-left text-[13px] text-muted-foreground disabled:opacity-60",
  );
  // A shared Sift's GitHub App may not resolve threads: GitHub does it.
  const shared = useQuery(sessionQuery).data?.mode === "server";
  const onGitHub = thread.comments[0]?.url ?? null;
  const resolve = actionProps(
    comments && !resolving
      ? () => comments.actions.setResolved(thread.id, !thread.isResolved)
      : undefined,
    resolving ? "Sending…" : undefined,
    "h-8",
  );
  return (
    <div className="flex flex-col gap-3 p-3">
      {thread.comments.map((comment) => (
        <div key={comment.id} className="flex flex-col gap-1">
          <CommentHeader comment={comment} />
          <Markdown text={comment.body} base={base} className="pl-6" />
        </div>
      ))}
      {replying ? (
        <CommentForm
          target={target}
          label={`a reply in the thread on ${thread.path}`}
          single={{ label: "Reply", unavailable: single }}
          className="-mx-2.5 rounded-md border p-2.5"
        />
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" {...reply}>
            Reply…
          </button>
          {shared ? (
            onGitHub && (
              <a
                href={onGitHub}
                target="_blank"
                rel="noreferrer"
                className="text-[13px] text-muted-foreground underline underline-offset-2 hover:text-foreground"
              >
                {thread.isResolved ? "Unresolve on GitHub" : "Resolve on GitHub"}
              </a>
            )
          ) : (
            <Button type="button" variant="outline" size="sm" {...resolve}>
              {thread.isResolved ? "Unresolve" : "Resolve"}
            </Button>
          )}
        </div>
      )}
      {resolveError !== null && (
        <WriteError>
          The thread was not {thread.isResolved ? "unresolved" : "resolved"}. {resolveError}
        </WriteError>
      )}
    </div>
  );
}

/** A review thread away from its lines: names them, and starts closed when it is resolved. */
export function ThreadCard({
  thread,
  base,
  params,
}: {
  thread: ReviewThread;
  base: string;
  params: PrParams;
}) {
  const [open, setOpen] = useState(!thread.isResolved);
  const Chevron = open ? ChevronDown : ChevronRight;
  const place = threadPlace(thread);
  const text = place ? `${thread.path} · ${place}` : thread.path;
  return (
    <article aria-label={`Review thread on ${text}`} className="rounded-lg border bg-card">
      <div
        className={cn(
          "flex items-center gap-2 px-2 py-1.5 [&>button]:shrink-0",
          open && "border-b",
        )}
      >
        <button
          type="button"
          aria-expanded={open}
          aria-label={`${open ? "Hide" : "Show"} the thread on ${text}`}
          className="grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-muted"
          onClick={() => setOpen(!open)}
        >
          <Chevron aria-hidden="true" className="size-3.5" />
        </button>
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs [overflow-wrap:anywhere]">
          {thread.line !== null && !thread.isOutdated ? (
            <FilesLink
              params={params}
              target={{ path: thread.path, line: { side: thread.side, number: thread.line } }}
              className="text-info hover:underline"
            >
              {text}
            </FilesLink>
          ) : (
            <span>{text}</span>
          )}
          {thread.isResolved && <Tag>Resolved</Tag>}
          {thread.isOutdated && <Tag>Outdated</Tag>}
        </span>
        {!open && (
          <span className="px-1 text-xs whitespace-nowrap text-muted-foreground">
            {plural(thread.comments.length, "comment")}
          </span>
        )}
      </div>
      {open && <ThreadBody thread={thread} base={base} />}
    </article>
  );
}

/** Threads that have no line to be under. Nothing when there are none. */
export function ThreadList({
  title,
  threads,
  base,
  params,
}: {
  title: string;
  threads: readonly ReviewThread[];
  base: string;
  params: PrParams;
}) {
  if (threads.length === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <h2 className="m-0 text-[13px] font-medium text-muted-foreground">{title}</h2>
      {threads.map((thread) => (
        <ThreadCard key={thread.id} thread={thread} base={base} params={params} />
      ))}
    </section>
  );
}

/** A review thread under its line in a diff. A resolved one starts as one line. */
export function ThreadOnLine({ thread, base }: { thread: ReviewThread; base: string }) {
  const [open, setOpen] = useState(!thread.isResolved);
  const Chevron = open ? ChevronDown : ChevronRight;
  const place = threadPlace(thread);
  return (
    <article
      aria-label={`Review thread on ${thread.path}${place ? `, ${place}` : ""}`}
      data-thread={thread.id}
      className="sticky left-0 mx-3 my-2 w-[calc(100cqi-24px)] max-w-[760px] rounded-lg border bg-background font-sans text-sm leading-[1.45]"
    >
      <button
        type="button"
        aria-expanded={open}
        className={cn(
          "flex min-h-8 w-full cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-2.5 py-1 text-left text-[13px] text-muted-foreground hover:bg-muted [&_svg]:size-3.5 [&_svg]:shrink-0",
          open && "rounded-b-none border-b",
        )}
        onClick={() => setOpen(!open)}
      >
        <Chevron aria-hidden="true" />
        <MessageSquare aria-hidden="true" />
        Review thread
        {/* A thread on one line is under it. */}
        {thread.startLine !== null && thread.startLine !== thread.line && place && (
          <span>on {place}</span>
        )}
        {thread.isResolved && <Tag>Resolved</Tag>}
        <span className="text-xs">{plural(thread.comments.length, "comment")}</span>
      </button>
      {open && <ThreadBody thread={thread} base={base} />}
    </article>
  );
}

function Tag({ children }: { children: ReactNode }) {
  return <span className={cn(BADGE, "font-sans text-muted-foreground")}>{children}</span>;
}
