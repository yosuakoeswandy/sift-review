// One decision to confirm. Everything the agent wrote is rendered as text.

import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Code,
  MessageSquare,
  Signpost,
  User,
} from "lucide-react";
import type { ReviewThread } from "@sift/api-types";
import { useId, useState, type ReactNode } from "react";
import { CommentForm } from "@/components/pull-request/comment-form";
import { DiffLines } from "@/components/pull-request/diff-lines";
import { FilesLink, type PrParams } from "@/components/pull-request/files-link";
import { actionProps } from "@/components/pull-request/not-yet";
import { Button } from "@/components/ui/button";
import { WriteError } from "@/components/problem";
import { formKey, useCommentState, useComments } from "@/lib/comments";
import { plural, shortSha } from "@/lib/format";
import type { FilesViewName } from "@/lib/pr-search";
import type { AnchorView, AnswerView, DecisionView, DiffChoice } from "@/lib/pr-view";
import { useDecisionAnswers, type DecisionHandlers } from "@/lib/review-writes";
import { cn } from "@/lib/utils";

const KINDS: Record<DecisionView["decision"]["kind"], string> = {
  product: "Product",
  behavior: "Behavior",
  data: "Data",
  scope: "Scope",
  tradeoff: "Trade-off",
  security: "Security",
  architecture: "Architecture",
};
const IMPACTS: Record<DecisionView["decision"]["impact"], string> = {
  high: "High impact",
  medium: "Medium impact",
  low: "Low impact",
};

export function DecisionCard({
  view,
  params,
  diff,
}: {
  view: DecisionView;
  params: PrParams;
  /** The diff that the anchors are of. */
  diff: DiffChoice;
}) {
  const { decision, number, total, anchors } = view;
  const headingId = useId();
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const toggle = (index: number) => {
    const next = new Set(open);
    if (!next.delete(index)) next.add(index);
    setOpen(next);
  };

  return (
    <article
      aria-labelledby={headingId}
      data-decision={decision.id}
      className="overflow-hidden rounded-lg border bg-card"
    >
      <div className="flex flex-col gap-2 px-4 py-3.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <span
            aria-hidden="true"
            className="text-xs font-medium text-muted-foreground tabular-nums"
          >
            {number} of {total}
          </span>
          <DecisionTags view={view} />
        </div>
        <h3
          id={headingId}
          className="m-0 text-sm leading-[1.4] font-semibold text-pretty [overflow-wrap:anywhere]"
        >
          <span className="sr-only">
            Decision {number} of {total}:{" "}
          </span>
          {decision.title}
        </h3>
        <p className="m-0 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
          {decision.detail}
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {anchors.map((anchor, index) => (
            <AnchorControl
              key={index}
              anchor={anchor}
              open={open.has(index)}
              onToggle={() => toggle(index)}
              params={params}
              diff={diff}
            />
          ))}
        </div>
        <AnswersOf view={view} params={params} />
      </div>
      {anchors.map(
        (anchor, index) =>
          open.has(index) && (
            <div
              key={index}
              className="border-t"
              data-anchor={`${anchor.path}:${anchor.startLine}`}
            >
              <div className="bg-muted/45 px-4 py-1.5 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
                {anchor.path}
              </div>
              <DiffLines lines={anchor.lines} label={`${anchor.name}, ${anchor.linesText}`} />
            </div>
          ),
      )}
    </article>
  );
}

const TAG =
  "inline-flex h-[22px] items-center gap-[5px] rounded-full border px-2 text-xs font-medium whitespace-nowrap text-muted-foreground [&_svg]:size-3";

function DecisionTags({ view: { decision } }: { view: DecisionView }) {
  return (
    <>
      <span className={TAG}>{KINDS[decision.kind]}</span>
      <span className={TAG}>{IMPACTS[decision.impact]}</span>
      {decision.source === "description" ? (
        <span className={TAG}>
          <User aria-hidden="true" />
          Stated by author
        </span>
      ) : (
        <span className={cn(TAG, "border-info/45 text-info")}>
          <Code aria-hidden="true" />
          Found in code
        </span>
      )}
    </>
  );
}

function AnchorControl({
  anchor,
  open,
  onToggle,
  params,
  diff,
}: {
  anchor: AnchorView;
  open: boolean;
  onToggle: () => void;
  params: PrParams;
  diff: DiffChoice;
}) {
  const toggleLabel = `${open ? "Hide" : "Show"} ${anchor.linesText} of ${anchor.name}`;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <span className="inline-flex min-w-0 items-center gap-0.5">
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        aria-expanded={open}
        aria-label={toggleLabel}
        title={toggleLabel}
        onClick={onToggle}
      >
        <Chevron aria-hidden="true" className="size-3.5" />
      </Button>
      <AnchorLink anchor={anchor} params={params} diff={diff} />
    </span>
  );
}

function AnchorLink({
  anchor,
  params,
  diff,
}: {
  anchor: AnchorView;
  params: PrParams;
  diff: DiffChoice;
}) {
  return (
    <FilesLink
      params={params}
      // The last line: that is where a decision's card goes in the diff.
      target={{ path: anchor.path, line: { side: anchor.side, number: anchor.endLine } }}
      diff={diff}
      keepView
      title={`${anchor.path}, in Files changed`}
      className="font-mono text-[12.5px] text-info [overflow-wrap:anywhere] hover:underline"
    >
      {anchor.name} · {anchor.linesText}
    </FilesLink>
  );
}

/** The card of a decision among the lines of a diff, under what it is about. */
export function DecisionOnLines({
  view,
  id,
  elsewhere,
  within,
  params,
  diff,
  onPrevious,
  onNext,
}: {
  view: DecisionView;
  /** To scroll to. */
  id: string;
  /** The anchors that this card is not at. */
  elsewhere: readonly AnchorView[];
  /** What Previous and Next move through. */
  within: FilesViewName;
  params: PrParams;
  diff: DiffChoice;
  /** Absent at the first and the last card. */
  onPrevious?: () => void;
  onNext?: () => void;
}) {
  const { decision, number, total } = view;
  const headingId = useId();
  // Under a file in one view, under a slice of a step in the other.
  const Heading = within === "walkthrough" ? "h5" : "h3";
  const order = within === "walkthrough" ? "the walkthrough" : "the diff";
  return (
    <article
      id={id}
      tabIndex={-1}
      aria-labelledby={headingId}
      data-decision={decision.id}
      className="sticky left-0 mx-3 my-2 flex w-[calc(100cqi-24px)] max-w-[760px] flex-col gap-2 rounded-lg border border-info/45 bg-[color-mix(in_srgb,var(--info)_7%,var(--background))] p-3 font-sans text-sm leading-[1.45]"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <span
          aria-hidden="true"
          className="inline-flex items-center gap-1.5 text-xs font-semibold text-info [&_svg]:size-3.5"
        >
          <Signpost />
          Decision {number} of {total}
        </span>
        <DecisionTags view={view} />
        <span className="flex-[999_1_0]" />
        <span role="group" aria-label="Move between decisions" className="inline-flex gap-0.5">
          <MoveButton
            onClick={onPrevious}
            title={`${onPrevious ? "Previous" : "First"} decision in ${order}`}
          >
            <ArrowUp aria-hidden="true" className="size-3.5" />
            Previous
          </MoveButton>
          <MoveButton onClick={onNext} title={`${onNext ? "Next" : "Last"} decision in ${order}`}>
            Next
            <ArrowDown aria-hidden="true" className="size-3.5" />
          </MoveButton>
        </span>
      </div>
      <Heading
        id={headingId}
        className="m-0 text-sm leading-[1.4] font-semibold text-pretty [overflow-wrap:anywhere]"
      >
        <span className="sr-only">
          Decision {number} of {total}:{" "}
        </span>
        {decision.title}
      </Heading>
      <p className="m-0 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
        {decision.detail}
      </p>
      {elsewhere.length > 0 && (
        <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
          Also at
          {elsewhere.map((anchor, index) => (
            <AnchorLink key={index} anchor={anchor} params={params} diff={diff} />
          ))}
        </p>
      )}
      <AnswersOf view={view} params={params} />
    </article>
  );
}

function MoveButton({
  onClick,
  title,
  children,
}: {
  onClick?: () => void;
  title: string;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      className="h-[26px] px-2 text-[12.5px]"
      disabled={!onClick}
      title={title}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function Response({ who, children }: { who: string; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label={`${who} response`}
      className="flex min-w-0 flex-[1_1_240px] flex-wrap content-start items-center gap-x-2.5 gap-y-1.5 rounded-md border bg-background px-2.5 py-2"
    >
      <span className="w-full text-xs font-medium text-muted-foreground">{who}</span>
      {children}
    </div>
  );
}

const STATUS = "inline-flex items-center gap-1.5 text-[13px] font-medium [&_svg]:size-3.5";

function Done({ children }: { children: ReactNode }) {
  return (
    <span className={cn(STATUS, "text-ok")}>
      <Check aria-hidden="true" />
      {children}
    </span>
  );
}

function AnsweredAt({ sha }: { sha: string }) {
  return (
    <span className="text-xs text-muted-foreground">
      at <code className="font-mono">{shortSha(sha)}</code>
    </span>
  );
}

/** The person's answer to a decision of the page, from the page's answers. */
function AnswersOf({ view, params }: { view: DecisionView; params?: PrParams }) {
  const answering = useDecisionAnswers();
  const id = view.decision.id;
  const discussing = useCommentState((state) =>
    state.forms.has(formKey({ kind: "discuss", decisionId: id })),
  );
  const answer = answering.answers.get(id);
  if (!answer) return null;
  const threadId = answer.reviewer?.response?.githubThreadId ?? null;
  return (
    <>
      <DecisionResponses
        number={view.number}
        answer={answer}
        handlers={answering.handlersFor(id)}
        error={answering.errorOf(id)}
        busy={answering.busy(id) || discussing}
        thread={
          params && answer.reviewer?.response?.answer === "discuss" ? (
            <ThreadLink
              params={params}
              thread={answering.threadOf(threadId)}
              anchor={view.anchors[0]}
            />
          ) : null
        }
      />
      {discussing && <DiscussForm view={view} />}
    </>
  );
}

/** Where the discussion of a decision is: its thread, or the anchor it was opened on. */
function ThreadLink({
  params,
  thread,
  anchor,
}: {
  params: PrParams;
  thread: ReviewThread | null;
  anchor: AnchorView | undefined;
}) {
  const place =
    thread && thread.line !== null && !thread.isOutdated
      ? { path: thread.path, line: { side: thread.side, number: thread.line } }
      : anchor
        ? { path: anchor.path, line: { side: anchor.side, number: anchor.endLine } }
        : null;
  if (!place) return null;
  return (
    <FilesLink
      params={params}
      target={place}
      title="The thread in Files changed"
      className="inline-flex items-center gap-1 text-[13px] font-medium text-info hover:underline"
    >
      <MessageSquare aria-hidden="true" className="size-3.5" />
      {thread ? `Thread, ${plural(thread.comments.length, "comment")}` : "Thread"}
    </FilesLink>
  );
}

/** The comment that opens a thread on the decision's primary anchor. */
function DiscussForm({ view }: { view: DecisionView }) {
  const anchor = view.anchors[0];
  const base = useComments()?.base ?? "";
  if (!anchor) return null;
  return (
    <div className="rounded-md border bg-background">
      <p className="m-0 border-b px-2.5 py-1.5 text-[13px] text-muted-foreground">
        A thread on{" "}
        <span className="font-mono text-xs [overflow-wrap:anywhere]">
          {anchor.path}, {anchor.linesText}
        </span>
        , sent to GitHub at once
      </p>
      <CommentForm
        target={{ kind: "discuss", decisionId: view.decision.id }}
        label={`decision ${view.number}, at ${anchor.name} ${anchor.linesText}`}
        base={base}
        single={{ label: "Start the thread" }}
      />
    </div>
  );
}

/**
 * The author's and the reviewer's line. A control whose handler is missing is
 * disabled and says so.
 */
export function DecisionResponses({
  number,
  answer: { author, reviewer },
  handlers,
  error = null,
  busy = false,
  thread = null,
}: {
  /** Of the decision, counted from 1. */
  number: number;
  answer: AnswerView;
  handlers: DecisionHandlers;
  /** Why the last change failed. */
  error?: string | null;
  /** True while a change is on its way: the controls wait for it. */
  busy?: boolean;
  /** A link to the thread a "discuss" answer opened. */
  thread?: ReactNode;
}) {
  return (
    <div className="mt-1 flex flex-wrap gap-2" aria-busy={busy || undefined}>
      <Response who="Author">
        {author.kind === "stated" ? (
          <Done>Stated in the description</Done>
        ) : author.kind === "not-stated" ? (
          <span className={cn(STATUS, "text-muted-foreground")}>Not stated in the description</span>
        ) : author.kind === "confirmed" ? (
          <>
            <Done>Confirmed intended</Done>
            <AnsweredAt sha={author.response.headSha} />
            {handlers.onUndoConfirm && (
              <ActionButton onClick={handlers.onUndoConfirm} busy={busy}>
                Undo
              </ActionButton>
            )}
          </>
        ) : (
          <ActionButton onClick={handlers.onConfirm} busy={busy}>
            Confirm intended
          </ActionButton>
        )}
      </Response>
      {reviewer && (
        <Response who="Reviewer">
          <div
            role="group"
            aria-label={`Your response to decision ${number}`}
            className="inline-flex rounded-lg bg-muted p-0.5"
          >
            <Choice
              on={reviewer.response?.answer === "agree"}
              onClick={handlers.onAgree}
              busy={busy}
              title={
                reviewer.response?.answer === "agree" && handlers.onAgree
                  ? "Press again to withdraw your answer"
                  : undefined
              }
            >
              <Check aria-hidden="true" />
              Agree
            </Choice>
            <Choice
              on={reviewer.response?.answer === "discuss"}
              onClick={handlers.onDiscuss}
              unavailable={handlers.discussUnavailable}
              busy={busy}
              title={
                reviewer.response?.answer === "discuss" && handlers.onDiscuss
                  ? "Press again to withdraw your answer. The thread stays on GitHub."
                  : "Open a thread on the decision's lines"
              }
            >
              <MessageSquare aria-hidden="true" />
              Discuss
            </Choice>
          </div>
          {reviewer.response && (
            <>
              <span className="text-[13px] text-muted-foreground">
                {reviewer.response.answer === "discuss" ? "You want to discuss this" : "You agreed"}
              </span>
              <AnsweredAt sha={reviewer.response.headSha} />
              {thread}
            </>
          )}
        </Response>
      )}
      {error !== null && <WriteError>Your answer was not saved. {error}</WriteError>}
    </div>
  );
}

function ActionButton({
  onClick,
  busy = false,
  children,
}: {
  onClick?: () => void;
  /** Waiting for a change: disabled without saying that it is not available. */
  busy?: boolean;
  children: ReactNode;
}) {
  const { className, ...props } = busy
    ? { className: "", disabled: true }
    : { className: "", ...actionProps(onClick) };
  return (
    <Button
      variant="outline"
      size="sm"
      className={cn("h-[26px] px-2.5 text-[12.5px]", className)}
      {...props}
    >
      {children}
    </Button>
  );
}

function Choice({
  on,
  onClick,
  unavailable,
  busy = false,
  title,
  children,
}: {
  on: boolean;
  onClick?: () => void;
  /** Why it cannot be pressed, when it cannot. */
  unavailable?: string;
  busy?: boolean;
  title?: string;
  children: ReactNode;
}) {
  const { className, ...props } = busy
    ? { className: "", disabled: true }
    : { className: "", title, ...actionProps(onClick, unavailable) };
  return (
    <button
      type="button"
      aria-pressed={on}
      className={cn(
        "inline-flex h-[26px] cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium text-muted-foreground disabled:opacity-60 [&_svg]:size-3.5",
        "aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:opacity-100 aria-pressed:ring-1 aria-pressed:ring-border",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}
