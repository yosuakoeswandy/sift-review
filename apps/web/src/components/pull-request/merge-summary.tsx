// The box at the top of the overview: where the pull request stands.

import type { PrDetail } from "@sift/api-types";
import {
  ArrowDown,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleDashed,
  Clock,
  GitMerge,
  X,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { CheckList } from "@/components/signals";
import {
  approvalsCell,
  checksCell,
  commentsCell,
  decisionsCell,
  mergeStatus,
  reviewerViews,
  threadPlace,
  type Cell,
  type DecisionView,
  type ReviewStatus,
  type Tone,
} from "@/lib/pr-view";
import { plural } from "@/lib/format";
import { useDecisionAnswers } from "@/lib/review-writes";
import { cn } from "@/lib/utils";

const CIRCLES: Record<Tone, { Icon: typeof Check; style: string }> = {
  ok: { Icon: Check, style: "bg-ok-bg text-ok" },
  warn: { Icon: Clock, style: "bg-warn-bg text-warn" },
  bad: { Icon: X, style: "bg-bad-bg text-bad" },
  muted: { Icon: CircleDashed, style: "bg-muted text-muted-foreground" },
  info: { Icon: GitMerge, style: "bg-muted text-info" },
};

const BAR: Record<Tone, string> = {
  ok: "bg-ok",
  warn: "bg-warn",
  bad: "bg-bad",
  info: "bg-info",
  muted: "bg-muted-foreground/40",
};

type Section = "checks" | "comments" | "approvals";

export function MergeSummary({
  pr,
  decisions,
  onDecisions,
  onComments,
}: {
  pr: PrDetail;
  decisions: DecisionView[];
  /** Go to the decisions. */
  onDecisions: () => void;
  /** Go to the comments. */
  onComments: () => void;
}) {
  const [open, setOpen] = useState<Section | null>(null);
  const panelId = useId();
  const { answers } = useDecisionAnswers();
  const status = mergeStatus(pr);
  const { Icon, style } = CIRCLES[status.tone];
  const expands = (section: Section) => ({
    open: open === section,
    panelId,
    onClick: () => setOpen(open === section ? null : section),
  });

  return (
    <section aria-label="Merge status" className="overflow-hidden rounded-lg border bg-card">
      <div className="flex items-center gap-3 border-b px-4 py-3.5">
        <span className={cn("grid size-9 shrink-0 place-items-center rounded-full", style)}>
          <Icon aria-hidden="true" className="size-4" />
        </span>
        <div className="min-w-0">
          <h2 className="m-0 text-[15px] font-semibold tracking-[-0.01em]">{status.title}</h2>
          <p className="m-0 text-[13px] text-muted-foreground [overflow-wrap:anywhere]">
            {status.detail}
          </p>
        </div>
      </div>
      <div className="-mr-px -mb-px flex flex-wrap">
        <SummaryCell label="Checks" cell={checksCell(pr)} {...expands("checks")} />
        <SummaryCell label="Comments" cell={commentsCell(pr)} {...expands("comments")} />
        <SummaryCell label="Approvals" cell={approvalsCell(pr)} {...expands("approvals")} />
        {decisions.length > 0 && (
          <SummaryCell
            label="Decisions"
            cell={decisionsCell(decisions, answers)}
            onClick={onDecisions}
          />
        )}
      </div>
      {open && (
        <div id={panelId} className="border-t px-4 py-3 text-[13px]">
          {open === "checks" ? (
            <ChecksPanel pr={pr} />
          ) : open === "comments" ? (
            <CommentsPanel pr={pr} onComments={onComments} />
          ) : (
            <ApprovalsPanel pr={pr} />
          )}
        </div>
      )}
    </section>
  );
}

function SummaryCell({
  label,
  cell,
  open,
  panelId,
  onClick,
}: {
  label: string;
  cell: Cell;
  /** Undefined for a cell that goes somewhere instead of opening. */
  open?: boolean;
  panelId?: string;
  onClick: () => void;
}) {
  const Arrow = open === undefined ? ArrowDown : open ? ChevronDown : ChevronRight;
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={open ? panelId : undefined}
      className="flex min-w-0 flex-[1_1_200px] cursor-pointer flex-col gap-2.5 border-r border-b px-4 pt-3 pb-3.5 text-left hover:bg-muted/55"
      onClick={onClick}
    >
      <span className="flex w-full items-center gap-2">
        <span className="font-semibold">{label}</span>{" "}
        <span className="min-w-0 flex-1 text-[13px] text-muted-foreground tabular-nums">
          {cell.meta}
        </span>
        <Arrow aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      </span>
      <span
        aria-hidden="true"
        className="mt-auto flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full"
      >
        {cell.bar.length === 0 ? (
          <span className={cn("flex-1", BAR.muted)} />
        ) : (
          cell.bar.map((part, index) => (
            <span
              key={index}
              data-tone={part.tone}
              style={{ flexGrow: part.count }}
              className={cn("basis-0", BAR[part.tone])}
            />
          ))
        )}
      </span>
    </button>
  );
}

function Nothing({ children }: { children: ReactNode }) {
  return <p className="m-0 text-muted-foreground">{children}</p>;
}

function ChecksPanel({ pr }: { pr: PrDetail }) {
  if (pr.checks.items.length === 0) return <Nothing>No checks on this commit.</Nothing>;
  return (
    <div className="-mx-2 max-h-80 overflow-auto">
      <CheckList items={pr.checks.items} />
    </div>
  );
}

function CommentsPanel({ pr, onComments }: { pr: PrDetail; onComments: () => void }) {
  if (pr.comments.length + pr.threads.length === 0) {
    return <Nothing>No comments or review threads on this pull request.</Nothing>;
  }
  const open = pr.threads.filter((thread) => !thread.isResolved);
  return (
    <div className="flex flex-col items-start gap-2">
      {open.length === 0 ? (
        <Nothing>No unresolved review threads.</Nothing>
      ) : (
        <ul
          aria-label="Unresolved review threads"
          className="m-0 flex list-none flex-col gap-1 p-0"
        >
          {open.map((thread) => (
            <li key={thread.id} className="flex items-start gap-2">
              <CircleAlert aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-warn" />
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-mono text-xs">{thread.path}</span>{" "}
                <span className="text-muted-foreground">
                  {threadPlace(thread) ?? "outdated"}, {plural(thread.comments.length, "comment")}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
      <button
        type="button"
        className="cursor-pointer text-muted-foreground underline underline-offset-[3px] hover:text-foreground"
        onClick={onComments}
      >
        Go to comments
      </button>
    </div>
  );
}

const REVIEW_STATUS: Record<ReviewStatus, { Icon: typeof Check; color: string; text: string }> = {
  approved: { Icon: Check, color: "text-ok", text: "Approved" },
  "changes-requested": { Icon: X, color: "text-bad", text: "Changes requested" },
  requested: { Icon: Clock, color: "text-muted-foreground", text: "Review requested" },
};

/** Who reviews and where they stand; in the summary and in the sidebar. */
export function ReviewerList({ pr }: { pr: PrDetail }) {
  return (
    <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
      {reviewerViews(pr).map(({ user, statuses }) => (
        <li key={user.login} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <Avatar user={user} />
          <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{user.login}</span>
          {statuses.map((status) => {
            const { Icon, color, text } = REVIEW_STATUS[status];
            return (
              <span key={status} className={cn("inline-flex items-center gap-1", color)}>
                <Icon aria-hidden="true" className="size-3.5" />
                {text}
              </span>
            );
          })}
        </li>
      ))}
    </ul>
  );
}

function ApprovalsPanel({ pr }: { pr: PrDetail }) {
  return reviewerViews(pr).length === 0 ? (
    <Nothing>No reviews, and no reviewers have been requested.</Nothing>
  ) : (
    <ReviewerList pr={pr} />
  );
}
