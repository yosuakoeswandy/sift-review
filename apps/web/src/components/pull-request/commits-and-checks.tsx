// The Commits and Checks tabs.

import type { PrCommit, PrDetail } from "@sift/api-types";
import { Code } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { CopyButton } from "@/components/pull-request/copy-button";
import { CHECKS, checksSentence } from "@/components/signals";
import { Button } from "@/components/ui/button";
import { duration, relativeTime, shortSha } from "@/lib/format";
import { repoUrl } from "@/lib/pr-view";
import { cn } from "@/lib/utils";

const day = (iso: string) =>
  new Date(iso).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" });

/** Runs of commits of the same day, in the order given. */
function byDay(commits: PrCommit[]): { day: string; commits: PrCommit[] }[] {
  const groups: { day: string; commits: PrCommit[] }[] = [];
  for (const commit of commits) {
    const last = groups.at(-1);
    if (last?.day === day(commit.authoredAt)) last.commits.push(commit);
    else groups.push({ day: day(commit.authoredAt), commits: [commit] });
  }
  return groups;
}

export function CommitsTab({ pr }: { pr: PrDetail }) {
  const repo = repoUrl(pr);
  if (pr.commits.length === 0) return <p className="m-0 text-muted-foreground">No commits.</p>;
  return (
    <div className="flex flex-col gap-5">
      {byDay(pr.commits).map((group, index) => (
        <section key={index} className="flex flex-col gap-2">
          <h2 className="m-0 px-0.5 text-[13px] font-medium text-muted-foreground">
            Commits on {group.day}
          </h2>
          <ul className="m-0 list-none rounded-lg border bg-card p-0">
            {group.commits.map((commit) => (
              <li
                key={commit.sha}
                className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t px-3.5 py-3 first:border-t-0"
              >
                <div className="flex min-w-0 flex-[999_1_240px] flex-col gap-[3px]">
                  <a
                    href={`${repo}/commit/${commit.sha}`}
                    target="_blank"
                    rel="noreferrer"
                    className="font-medium [overflow-wrap:anywhere] hover:underline"
                  >
                    {commit.messageHeadline}
                  </a>
                  <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
                    {commit.author && <Avatar user={commit.author} />}
                    <span>
                      {commit.author?.login ?? "unknown"} committed{" "}
                      {relativeTime(commit.authoredAt)}
                    </span>
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <code className="px-1.5 font-mono text-[12.5px]">{shortSha(commit.sha)}</code>
                  <CopyButton text={commit.sha} label="Copy commit SHA" />
                  <Button variant="ghost" size="icon" className="size-7" asChild>
                    <a
                      href={`${repo}/tree/${commit.sha}`}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="Browse files at this commit on GitHub"
                      title="Browse files at this commit on GitHub"
                    >
                      <Code aria-hidden="true" className="size-3.5" />
                    </a>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export function ChecksTab({ pr }: { pr: PrDetail }) {
  const { checks } = pr;
  if (checks.items.length === 0) {
    return <p className="m-0 text-muted-foreground">No checks on this commit.</p>;
  }
  const overall = CHECKS[overallCheckStatus(checks)];
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <overall.Icon aria-hidden="true" className={cn("size-[18px]", overall.color)} />
        <h2 className="m-0 flex-[999_1_240px] text-base font-semibold tracking-[-0.01em]">
          {checksSentence(checks)}
        </h2>
        <span className="text-[13px] text-muted-foreground">
          Latest commit <code className="font-mono">{shortSha(pr.head.sha)}</code>
        </span>
      </div>
      <ul className="m-0 list-none rounded-lg border bg-card p-0">
        {checks.items.map((item, index) => {
          const { Icon, color, label } = CHECKS[item.status];
          const time =
            item.durationSeconds !== null && (item.status === "passed" || item.status === "failed")
              ? ` in ${duration(item.durationSeconds)}`
              : "";
          return (
            <li
              key={`${index}-${item.name}`}
              className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t px-3.5 py-3 first:border-t-0"
            >
              <Icon aria-hidden="true" className={cn("size-4 shrink-0", color)} />
              <span className="min-w-0 flex-[999_1_200px] font-medium [overflow-wrap:anywhere]">
                {item.name}
              </span>
              <span className="text-[13px] text-muted-foreground tabular-nums">
                {label}
                {time}
              </span>
              {item.url && (
                <Button variant="ghost" size="sm" asChild>
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Details of ${item.name}`}
                  >
                    Details
                  </a>
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function overallCheckStatus(checks: PrDetail["checks"]) {
  if (checks.failed > 0) return "failed";
  if (checks.pending > 0) return "pending";
  return checks.total > 0 ? "passed" : "skipped";
}
