import type { InboxRow as Row, UserRef } from "@sift/api-types";
import { Link } from "@tanstack/react-router";
import {
  CircleCheck,
  CircleX,
  ListChecks,
  MessageSquareWarning,
  TriangleAlert,
} from "lucide-react";
import { Avatar } from "@/components/avatar";
import { ChecksSignal, Labels, RiskBadge, StateIcon } from "@/components/signals";
import { plural, relativeTime } from "@/lib/format";
import { repoName } from "@/lib/inbox-filters";
import { cn } from "@/lib/utils";

const SIGNAL = "inline-flex items-center gap-[5px] whitespace-nowrap [&>svg]:size-3.5";

function People({ users, verb }: { users: UserRef[]; verb: string }) {
  return (
    <span className="inline-flex items-center pl-px">
      {users.slice(0, 3).map((user, index) => (
        <Avatar
          key={user.login}
          user={user}
          label={`${verb} by ${user.login}`}
          className={cn("ring-2 ring-card", index > 0 && "-ml-[3px]")}
        />
      ))}
      {users.length > 3 && (
        <span
          className="ml-1"
          title={users
            .slice(3)
            .map((user) => user.login)
            .join(", ")}
        >
          +{users.length - 3}
        </span>
      )}
    </span>
  );
}

export function InboxRow({ row, viewer, now }: { row: Row; viewer: UserRef; now: number }) {
  const { reviews, decisions } = row;
  const params = { owner: row.repo.owner, repo: row.repo.name, number: String(row.number) };
  // The person's own approval comes first.
  const approvers = [...reviews.approvedBy].sort(
    (a, b) => Number(b.login === viewer.login) - Number(a.login === viewer.login),
  );
  const decisionsDone = decisions !== null && decisions.answered === decisions.total;
  const decisionsText =
    decisions && `${decisions.answered} of ${plural(decisions.total, "decision")} answered`;

  return (
    <article className="flex items-start gap-4 border-t px-3.5 py-3 first:border-t-0 hover:bg-muted/55">
      <StateIcon state={row.state} isDraft={row.isDraft} className="mt-[3px]" />
      <div className="flex min-w-0 flex-1 flex-col gap-[3px]">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <Link
            to="/$owner/$repo/pull/$number"
            params={params}
            className="font-medium [overflow-wrap:anywhere] underline-offset-[3px] hover:underline"
          >
            {row.title}
          </Link>
          <RiskBadge triage={row.triage} />
          <Labels labels={row.labels} max={2} />
        </div>
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[13px] text-muted-foreground">
          <span>
            {repoName(row.repo)} #{row.number} ·{" "}
            {row.author.login === viewer.login ? "you" : row.author.login} · updated{" "}
            <time dateTime={row.updatedAt} title={new Date(row.updatedAt).toLocaleString()}>
              {relativeTime(row.updatedAt, now)}
            </time>
          </span>
          <ChecksSignal checks={row.checks} />
          {decisions && decisionsText && row.triage.summary && (
            <Link
              to="/$owner/$repo/pull/$number"
              params={params}
              className={cn(SIGNAL, "hover:text-foreground")}
              title={decisionsText}
              aria-label={`Decisions: ${decisionsText}`}
            >
              <ListChecks aria-hidden="true" className={cn(decisionsDone && "text-ok")} />
              <span className="tabular-nums">
                {decisions.answered}/{decisions.total}
              </span>
            </Link>
          )}
          {row.unresolvedThreads > 0 && (
            <span className={SIGNAL} title={plural(row.unresolvedThreads, "unresolved comment")}>
              <MessageSquareWarning aria-hidden="true" />
              <span className="tabular-nums">{row.unresolvedThreads}</span>
              <span className="sr-only">unresolved comments</span>
            </span>
          )}
          {approvers.length > 0 && (
            <span className={SIGNAL}>
              <CircleCheck aria-hidden="true" className="text-ok" />
              <People users={approvers} verb="Approved" />
            </span>
          )}
          {reviews.changesRequestedBy.length > 0 && (
            <span className={SIGNAL}>
              <CircleX aria-hidden="true" className="text-bad" />
              <People users={reviews.changesRequestedBy} verb="Changes requested" />
            </span>
          )}
          {row.mergeable === "conflicting" && (
            <span className={SIGNAL}>
              <TriangleAlert aria-hidden="true" />
              Merge conflicts
            </span>
          )}
        </div>
      </div>
    </article>
  );
}
