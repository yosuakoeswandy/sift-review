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
import { useId, useState, type ReactNode } from "react";
import { DiffLines } from "@/components/pull-request/diff-lines";
import { FilesLink, type PrParams } from "@/components/pull-request/files-link";
import { actionProps } from "@/components/pull-request/not-yet";
import { Button } from "@/components/ui/button";
import { shortSha } from "@/lib/format";
import type { FilesViewName } from "@/lib/pr-search";
import type { AnchorView, DecisionView, DiffChoice } from "@/lib/pr-view";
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

/** What the person can do. A missing handler leaves its control disabled. */
export interface DecisionHandlers {
  onAgree?: () => void;
  onDiscuss?: () => void;
  onConfirm?: () => void;
}

export function DecisionCard({
  view,
  params,
  diff,
  handlers = {},
}: {
  view: DecisionView;
  params: PrParams;
  /** The diff that the anchors are of. */
  diff: DiffChoice;
  handlers?: DecisionHandlers;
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
        <DecisionResponses view={view} handlers={handlers} />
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
  handlers = {},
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
  handlers?: DecisionHandlers;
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
      <DecisionResponses view={view} handlers={handlers} />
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

/** The author's and the reviewer's line. Reused wherever a decision is shown. */
export function DecisionResponses({
  view,
  handlers,
}: {
  view: DecisionView;
  handlers: DecisionHandlers;
}) {
  const { author, reviewer, number } = view;
  return (
    <div className="mt-1 flex flex-wrap gap-2">
      <Response who="Author">
        {author.kind === "stated" ? (
          <Done>Stated in the description</Done>
        ) : author.kind === "not-stated" ? (
          <span className={cn(STATUS, "text-muted-foreground")}>Not stated in the description</span>
        ) : author.kind === "confirmed" ? (
          <>
            <Done>Confirmed intended</Done>
            <AnsweredAt sha={author.response.headSha} />
          </>
        ) : (
          <ActionButton onClick={handlers.onConfirm}>Confirm intended</ActionButton>
        )}
      </Response>
      {reviewer && (
        <Response who="Reviewer">
          <div
            role="group"
            aria-label={`Your response to decision ${number}`}
            className="inline-flex rounded-lg bg-muted p-0.5"
          >
            <Choice on={reviewer.response?.answer === "agree"} onClick={handlers.onAgree}>
              <Check aria-hidden="true" />
              Agree
            </Choice>
            <Choice on={reviewer.response?.answer === "discuss"} onClick={handlers.onDiscuss}>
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
            </>
          )}
        </Response>
      )}
    </div>
  );
}

function ActionButton({ onClick, children }: { onClick?: () => void; children: ReactNode }) {
  const { className, ...props } = { className: "", ...actionProps(onClick) };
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
  children,
}: {
  on: boolean;
  onClick?: () => void;
  children: ReactNode;
}) {
  const { className, ...props } = { className: "", ...actionProps(onClick) };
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
