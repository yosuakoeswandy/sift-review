// Small status pieces of a pull request, shared by the inbox and the pull request page.

import type { CheckItem, CheckSummary, LabelRef, TriageRun, TriageState } from "@sift/api-types";
import {
  Ban,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDot,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  LoaderCircle,
  Minus,
  TriangleAlert,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { duration, plural, shortSha } from "@/lib/format";
import { phaseText, queuePosition, runElapsed } from "@/lib/triage-run";
import { cn } from "@/lib/utils";

export const BADGE =
  "inline-flex h-[22px] items-center gap-1 rounded-full border px-2 text-xs font-medium whitespace-nowrap [&_svg]:size-3";
const SIGNAL_BUTTON =
  "-mx-1.5 -my-0.5 inline-flex cursor-pointer items-center gap-[5px] rounded-[5px] px-1.5 py-0.5 whitespace-nowrap hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground";

/** Open, draft, merged or closed. */
export function StateIcon({
  state,
  isDraft,
  className,
}: {
  state: "open" | "closed" | "merged";
  isDraft: boolean;
  className?: string;
}) {
  const [Icon, color, label] =
    state === "merged"
      ? ([GitMerge, "text-info", "Merged"] as const)
      : state === "closed"
        ? ([GitPullRequestClosed, "text-bad", "Closed"] as const)
        : isDraft
          ? ([GitPullRequestDraft, "text-muted-foreground", "Draft"] as const)
          : ([GitPullRequest, "text-ok", "Open"] as const);
  return <Icon role="img" aria-label={label} className={cn("size-4 shrink-0", color, className)} />;
}

const TIERS = {
  low: { label: "Low risk", Icon: CircleCheck, style: "border-transparent bg-ok-bg text-ok" },
  medium: {
    label: "Medium risk",
    Icon: CircleAlert,
    style: "border-transparent bg-warn-bg text-warn",
  },
  high: {
    label: "High risk",
    Icon: TriangleAlert,
    style: "border-transparent bg-bad-bg text-bad",
  },
};

const PENDING = "border-dashed border-input text-muted-foreground";

/** The risk tier, or how far Sift is with finding it. Nothing for a pull request that was never triaged. */
export function RiskBadge({
  triage,
  headSha,
  size = "sm",
  children,
}: {
  triage: TriageState;
  /** The pull request's head commit, to name it when the triage is of an older one. */
  headSha?: string;
  size?: "sm" | "lg";
  /** More to say, under the headline. */
  children?: ReactNode;
}) {
  const { summary, stale, activeRun, lastRun } = triage;
  const [open, setOpen] = useState(false);
  const followed = useRef(false);
  const badge = cn(BADGE, size === "lg" && "h-7 px-3 text-[13px] font-semibold [&_svg]:size-3.5");
  if (!summary) {
    if (activeRun) {
      return (
        <Popover>
          <PopoverTrigger
            className={cn(badge, PENDING, "cursor-pointer hover:text-foreground")}
            aria-label="Analyzing. Show progress"
          >
            <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
            Analyzing
          </PopoverTrigger>
          <PopoverContent className="px-3.5 py-3 text-[13px]">
            <RunDetails run={activeRun} />
            <small className="mt-1 block text-xs text-muted-foreground">
              Its risk tier appears here when it finishes.
            </small>
          </PopoverContent>
        </Popover>
      );
    }
    if (lastRun?.status === "failed" && lastRun.failureKind !== "cancelled") {
      return (
        <span className={cn(badge, PENDING)} title={lastRun.error ?? undefined}>
          <CircleAlert aria-hidden="true" />
          Triage failed
        </span>
      );
    }
    return null;
  }

  const { label, Icon, style } = TIERS[summary.tier];
  const provisional = activeRun !== null;
  const sha = <code className="font-mono">{shortSha(summary.headSha)}</code>;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        className={cn(
          badge,
          "cursor-pointer hover:border-current/50 aria-expanded:border-current/50",
          provisional || stale ? PENDING : style,
        )}
        aria-label={`${label}${provisional ? ", re-analyzing" : stale ? ", from an older commit" : ""}. Show why`}
      >
        {provisional ? (
          <LoaderCircle aria-hidden="true" className="motion-safe:animate-spin" />
        ) : (
          <Icon aria-hidden="true" />
        )}
        {label}
        {stale && !provisional && " (older commit)"}
      </PopoverTrigger>
      <PopoverContent
        className="max-h-[var(--radix-popover-content-available-height)] w-[min(380px,calc(100vw-32px))] overflow-auto px-3.5 py-3 text-[13px]"
        onClick={(event) => {
          // A link in it leads somewhere else on the page.
          if (event.target instanceof Element && event.target.closest("a")) {
            followed.current = true;
            setOpen(false);
          }
        }}
        onCloseAutoFocus={(event) => {
          // Focus on the badge would scroll the page back up to it.
          if (followed.current) event.preventDefault();
          followed.current = false;
        }}
      >
        <p className="m-0 font-medium [overflow-wrap:anywhere]">{summary.headline}</p>
        {children}
        {provisional && activeRun && (
          <div className="mt-2.5 border-t pt-2">
            <RunDetails run={activeRun} />
          </div>
        )}
        <small className="mt-2 block text-xs text-muted-foreground">
          {provisional ? (
            <>Sift is re-analyzing. This tier is from {sha} and may change.</>
          ) : stale ? (
            <>
              Triaged at {sha};{" "}
              {headSha ? (
                <span className="text-warn">
                  the head is now <code className="font-mono">{shortSha(headSha)}</code>
                </span>
              ) : (
                "the pull request has newer commits"
              )}
              .
            </>
          ) : (
            <>Triaged at {sha}</>
          )}
        </small>
        {lastRun?.status === "failed" && lastRun.failureKind !== "cancelled" && lastRun.error && (
          <small className="mt-1 block text-xs text-bad">Last run failed: {lastRun.error}</small>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** What an active run is doing, how long it has taken, and its place in the queue. */
function RunDetails({ run }: { run: TriageRun }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const position = queuePosition(run);
  return (
    <p className="m-0 tabular-nums">
      <span className="font-medium">{phaseText(run)}</span> · {runElapsed(run, now)}
      {position && <span className="block text-muted-foreground">{position}</span>}
    </p>
  );
}

/** GitHub labels: text with a colour dot, never a filled pill, so they cannot be mistaken for the risk tier. */
export function Labels({ labels, max = Infinity }: { labels: LabelRef[]; max?: number }) {
  if (labels.length === 0) return null;
  return (
    <span
      className="inline-flex flex-wrap items-center gap-x-2.5 text-xs text-muted-foreground"
      title={`Labels: ${labels.map((label) => label.name).join(", ")}`}
    >
      {labels.slice(0, max).map((label) => (
        <span key={label.name} className="inline-flex items-center gap-[5px]">
          <i
            className="size-2 rounded-full ring-1 ring-foreground/20 ring-inset"
            style={{ background: /^[0-9a-f]{6}$/i.test(label.color) ? `#${label.color}` : "gray" }}
          />
          {label.name}
        </span>
      ))}
      {labels.length > max && <span>+{labels.length - max}</span>}
    </span>
  );
}

export const CHECKS: Record<
  CheckItem["status"],
  { Icon: typeof Check; color: string; label: string }
> = {
  passed: { Icon: Check, color: "text-ok", label: "Passed" },
  failed: { Icon: X, color: "text-bad", label: "Failed" },
  pending: { Icon: CircleDot, color: "text-warn", label: "Running" },
  skipped: { Icon: Ban, color: "text-muted-foreground", label: "Skipped" },
  neutral: { Icon: Minus, color: "text-muted-foreground", label: "Neutral" },
};

export function CheckList({ items }: { items: CheckItem[] }) {
  return (
    <ul className="m-0 list-none p-0">
      {items.map((item, index) => {
        const { Icon, color, label } = CHECKS[item.status];
        const time =
          item.status === "passed" || item.status === "failed" ? item.durationSeconds : null;
        return (
          <li
            key={`${index}-${item.name}`}
            className="flex items-center gap-2 px-2 py-1.5 text-[13px]"
          >
            <Icon role="img" aria-label={label} className={cn("size-3.5 shrink-0", color)} />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {item.url ? (
                <a href={item.url} target="_blank" rel="noreferrer" className="hover:underline">
                  {item.name}
                </a>
              ) : (
                item.name
              )}
            </span>
            <small className="text-xs text-muted-foreground tabular-nums">
              {time !== null ? duration(time) : label}
            </small>
          </li>
        );
      })}
    </ul>
  );
}

export function checksSentence(checks: CheckSummary): string {
  if (checks.failed > 0) return `${checks.failed} of ${plural(checks.total, "check")} failed`;
  if (checks.pending > 0) return `${checks.pending} of ${plural(checks.total, "check")} running`;
  if (checks.total === 0) return plural(checks.items.length, "check") + " skipped";
  return `${plural(checks.total, "check")} passed`;
}

/** Checks passed out of total; opens the list. Nothing when the pull request has no checks. */
export function ChecksSignal({ checks }: { checks: CheckSummary }) {
  if (checks.items.length === 0) return null;
  const { Icon, color } =
    CHECKS[
      checks.failed > 0
        ? "failed"
        : checks.pending > 0
          ? "pending"
          : checks.total > 0
            ? "passed"
            : "skipped"
    ];
  const sentence = checksSentence(checks);
  return (
    <Popover>
      <PopoverTrigger className={SIGNAL_BUTTON} title={sentence} aria-label={`Checks: ${sentence}`}>
        <Icon aria-hidden="true" className={cn("size-3.5", color)} />
        <span className="tabular-nums">
          {checks.passed}/{checks.total}
        </span>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Checks"
        className="max-h-[min(360px,var(--radix-popover-content-available-height))] w-[min(360px,calc(100vw-32px))] overflow-auto"
      >
        <h3 className="m-0 px-2 py-1.5 text-xs font-medium text-muted-foreground">Checks</h3>
        <CheckList items={checks.items} />
      </PopoverContent>
    </Popover>
  );
}
