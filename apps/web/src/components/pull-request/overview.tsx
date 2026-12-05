import type { PrDetail, UserRef } from "@sift/api-types";
import { ChevronDown, ChevronRight, LoaderCircle } from "lucide-react";
import { useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { Markdown } from "@/components/markdown";
import { Notice } from "@/components/problem";
import { CommentCard, ThreadCard } from "@/components/pull-request/comment";
import { NewComment } from "@/components/pull-request/comment-form";
import { DecisionCard } from "@/components/pull-request/decision-card";
import type { PrParams } from "@/components/pull-request/files-link";
import { MergeSummary, ReviewerList } from "@/components/pull-request/merge-summary";
import { Labels } from "@/components/signals";
import { relativeTime, shortSha } from "@/lib/format";
import {
  answeredCount,
  COMMENT_FILTERS,
  conversation,
  decisionViews,
  participants,
  reviewerViews,
  shownDiff,
  triageNotices,
  type CommentFilter,
  type DecisionView,
} from "@/lib/pr-view";
import { useDecisionAnswers } from "@/lib/review-writes";

export function Count({ n }: { n: number }) {
  return (
    <span className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-muted px-1.5 text-xs font-medium text-foreground tabular-nums">
      {n}
    </span>
  );
}

export function OverviewTab({
  pr,
  params,
  viewer,
}: {
  pr: PrDetail;
  params: PrParams;
  /** The login of the person running Sift; null while it is not known. */
  viewer: string | null;
}) {
  const { triage } = pr;
  const decisions = useMemo(() => decisionViews(triage), [triage]);
  const [decisionsOpen, setDecisionsOpen] = useState(true);
  const decisionsRef = useRef<HTMLElement>(null);
  const commentsRef = useRef<HTMLElement>(null);
  const goTo = (element: HTMLElement | null) => {
    element?.scrollIntoView({ block: "start" });
    element?.focus({ preventScroll: true });
  };

  return (
    <div className="flex flex-wrap items-start gap-x-8 gap-y-6">
      <div className="flex min-w-0 flex-[999_1_min(560px,100%)] flex-col gap-5">
        <TriageNotices pr={pr} />
        <MergeSummary
          pr={pr}
          decisions={decisions}
          onDecisions={() => {
            setDecisionsOpen(true);
            goTo(decisionsRef.current);
          }}
          onComments={() => goTo(commentsRef.current)}
        />
        <article aria-label="Description" className="rounded-lg border bg-card">
          <p className="m-0 flex flex-wrap items-center gap-1.5 border-b px-4 py-2.5 text-[13px] text-muted-foreground">
            <span className="font-medium text-foreground">{pr.author.login}</span>
            opened this {relativeTime(pr.createdAt)}
          </p>
          {pr.body.trim() ? (
            <Markdown text={pr.body} base={pr.url} className="p-4" />
          ) : (
            <p className="m-0 p-4 text-muted-foreground">No description.</p>
          )}
        </article>
        {decisions.length > 0 && (
          <Decisions
            ref={decisionsRef}
            pr={pr}
            params={params}
            views={decisions}
            open={decisionsOpen}
            onToggle={() => setDecisionsOpen(!decisionsOpen)}
          />
        )}
        <Comments ref={commentsRef} pr={pr} params={params} viewer={viewer} />
      </div>
      <Sidebar pr={pr} />
    </div>
  );
}

function TriageNotices({ pr }: { pr: PrDetail }) {
  return triageNotices(pr.triageState, pr.head.sha).map((notice) => {
    const sha = (value: string) => <code className="font-mono">{shortSha(value)}</code>;
    switch (notice.kind) {
      case "failed":
        return <Notice key={notice.kind}>Triage failed: {notice.message}</Notice>;
      case "stale":
        return (
          <Notice key={notice.kind}>
            The risk tier and the decisions are of an older commit, {sha(notice.triagedSha)}. The
            pull request is now at {sha(notice.headSha)}.
          </Notice>
        );
      case "cancelled":
        return (
          <p
            key={notice.kind}
            role="status"
            className="m-0 rounded-lg bg-muted px-3 py-2 text-[13px] text-muted-foreground"
          >
            You cancelled the triage run of this commit.
          </p>
        );
      default:
        return (
          <p
            key={notice.kind}
            role="status"
            className="m-0 flex items-start gap-2 rounded-lg bg-muted px-3 py-2 text-[13px] text-muted-foreground"
          >
            <LoaderCircle
              aria-hidden="true"
              className="mt-0.5 size-3.5 shrink-0 motion-safe:animate-spin"
            />
            <span>
              {notice.kind === "analyzing" ? (
                notice.waiting ? (
                  "Sift will analyze this pull request once the runs before it are done. The risk tier and the decisions appear when it finishes."
                ) : (
                  "Sift is analyzing this pull request. The risk tier and the decisions appear when it finishes."
                )
              ) : (
                <>
                  {notice.waiting
                    ? "A new run of this pull request is waiting for the runs before it."
                    : "Sift is analyzing this pull request again."}{" "}
                  The risk tier and the decisions are from {sha(notice.triagedSha)} and may change.
                </>
              )}
            </span>
          </p>
        );
    }
  });
}

function Decisions({
  ref,
  pr,
  params,
  views,
  open,
  onToggle,
}: {
  ref: React.Ref<HTMLElement>;
  pr: PrDetail;
  params: PrParams;
  views: DecisionView[];
  open: boolean;
  onToggle: () => void;
}) {
  const id = useId();
  const { answers } = useDecisionAnswers();
  const Chevron = open ? ChevronDown : ChevronRight;
  // Of an older commit when the triage is stale; a link then leads to that commit's diff.
  const diff = shownDiff(pr).triage ? "current" : "triaged";
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-labelledby={`${id}-heading`}
      className="flex scroll-mt-3 flex-col gap-3 outline-none"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h2 id={`${id}-heading`} className="m-0 text-[15px] font-semibold tracking-[-0.01em]">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`${id}-list`}
            className="-mx-1.5 -my-1 inline-flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 hover:bg-muted"
            onClick={onToggle}
          >
            <Chevron aria-hidden="true" className="size-4 text-muted-foreground" />
            Decisions
            <Count n={views.length} />
          </button>
        </h2>
        <span className="min-w-0 flex-[999_1_200px] text-[13px] text-muted-foreground">
          Choices this pull request makes that a person should confirm.
        </span>
        <span className="text-[13px] text-muted-foreground tabular-nums">
          {answeredCount(answers)} of {views.length} answered
        </span>
      </div>
      {/* Hidden, not removed, so that opened anchors stay open. */}
      <div id={`${id}-list`} hidden={!open} className="flex flex-col gap-3 [&[hidden]]:hidden">
        {views.map((view) => (
          <DecisionCard key={view.decision.id} view={view} params={params} diff={diff} />
        ))}
      </div>
    </section>
  );
}

const FILTERS: Record<CommentFilter, { label: string; empty: string }> = {
  all: { label: "All", empty: "No comments yet." },
  unresolved: { label: "Unresolved", empty: "No unresolved threads." },
  yours: { label: "Yours", empty: "You have not commented on this pull request." },
};

function Comments({
  ref,
  pr,
  params,
  viewer,
}: {
  ref: React.Ref<HTMLElement>;
  pr: PrDetail;
  params: PrParams;
  viewer: string | null;
}) {
  const [filter, setFilter] = useState<CommentFilter>("all");
  const items = conversation(pr, filter, viewer);
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label="Comments"
      className="flex scroll-mt-3 flex-col gap-3 outline-none"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="m-0 flex-[999_1_120px] text-[15px] font-semibold tracking-[-0.01em]">
          Comments
        </h2>
        <div
          role="group"
          aria-label="Filter comments"
          className="inline-flex rounded-lg bg-muted p-0.5"
        >
          {COMMENT_FILTERS.map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={filter === value}
              className="h-[26px] cursor-pointer rounded-md px-2.5 text-[13px] font-medium text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-border"
              onClick={() => setFilter(value)}
            >
              {FILTERS[value].label}
            </button>
          ))}
        </div>
      </div>
      {items.length === 0 && (
        <p className="m-0 rounded-lg border border-dashed px-4 py-7 text-center text-[13px] text-muted-foreground">
          {FILTERS[filter].empty}
        </p>
      )}
      {items.map((item) =>
        item.kind === "comment" ? (
          <CommentCard key={item.id} comment={item.comment} base={pr.url} />
        ) : (
          <ThreadCard key={item.id} thread={item.thread} base={pr.url} params={params} />
        ),
      )}
      <NewComment base={pr.url} />
    </section>
  );
}

function SidebarSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2.5 border-t py-3 first:border-t-0 first:pt-0">
      <h2 className="m-0 text-[13px] font-medium text-muted-foreground">{title}</h2>
      {children}
    </section>
  );
}

function People({ users }: { users: UserRef[] }) {
  return (
    <ul className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1.5 p-0">
      {users.map((user) => (
        <li key={user.login} className="inline-flex min-w-0 items-center gap-1.5">
          <Avatar user={user} />
          <span className="[overflow-wrap:anywhere]">{user.login}</span>
        </li>
      ))}
    </ul>
  );
}

function Sidebar({ pr }: { pr: PrDetail }) {
  const none = (text: string) => <span className="text-muted-foreground">{text}</span>;
  const people = participants(pr);
  return (
    <aside
      aria-label="Details"
      className="flex min-w-0 flex-[1_1_260px] flex-col text-[13px] min-[900px]:max-w-[296px]"
    >
      <SidebarSection title="Reviewers">
        {reviewerViews(pr).length > 0 ? <ReviewerList pr={pr} /> : none("No reviews")}
      </SidebarSection>
      <SidebarSection title="Assignees">
        {pr.assignees.length > 0 ? <People users={pr.assignees} /> : none("No one assigned")}
      </SidebarSection>
      <SidebarSection title="Labels">
        {pr.labels.length > 0 ? <Labels labels={pr.labels} /> : none("None")}
      </SidebarSection>
      <SidebarSection title="Participants">
        <People users={people} />
      </SidebarSection>
    </aside>
  );
}
