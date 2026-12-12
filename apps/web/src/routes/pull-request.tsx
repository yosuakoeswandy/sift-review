// The pull request page: the frame that every tab sits in.

import type { PrDetail, TriageState } from "@sift/api-types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import {
  ArrowLeft,
  CircleCheck,
  ExternalLink,
  FileDiff,
  GitCommitHorizontal,
  List,
  RefreshCw,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { Notice, Problem } from "@/components/problem";
import { ChecksTab, CommitsTab } from "@/components/pull-request/commits-and-checks";
import { CopyButton } from "@/components/pull-request/copy-button";
import { FilesTab } from "@/components/pull-request/files-tab";
import type { PrParams } from "@/components/pull-request/files-link";
import { Count, OverviewTab } from "@/components/pull-request/overview";
import { TierDetails } from "@/components/pull-request/tier-details";
import { TriageControl } from "@/components/pull-request/triage-control";
import { Labels, RiskBadge, StateIcon } from "@/components/signals";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { plural, relativeTime } from "@/lib/format";
import { keptSearch, type PullRequestTab } from "@/lib/pr-search";
import { repoUrl } from "@/lib/pr-view";
import { CommentsProvider, useCommentsOf } from "@/lib/comments";
import { pullRequestKey, sessionQuery, useLiveTriage, usePullRequest } from "@/lib/queries";
import { DecisionAnswers, useDecisionAnswering } from "@/lib/review-writes";
import { cn } from "@/lib/utils";
import { NotFoundPage } from "@/routes/not-found";

const route = getRouteApi("/$owner/$repo/pull/$number");

export function PullRequestPage() {
  const { owner, repo, number } = route.useParams();
  // GitHub's numbers fit in 32 bits.
  if (!/^[1-9]\d{0,9}$/.test(number) || Number(number) > 0x7fffffff) return <NotFoundPage />;
  return (
    <LoadedPage key={`${owner}/${repo}/${number}`} {...{ owner, repo }} number={Number(number)} />
  );
}

function LoadedPage({ owner, repo, number }: { owner: string; repo: string; number: number }) {
  const query = usePullRequest(owner, repo, number);
  if (query.data) {
    return (
      <PullRequestFrame
        latest={query.data}
        updatedAt={query.dataUpdatedAt}
        params={{ owner, repo, number: String(number) }}
        problem={query.isError ? query.error.message : null}
      />
    );
  }
  if (query.isError) return <Problem error={query.error} retry={() => void query.refetch()} />;
  return (
    <p className="text-[13px] text-muted-foreground">
      Reading {owner}/{repo} #{number} from GitHub…
    </p>
  );
}

const TAB =
  "-mb-px inline-flex h-11 items-center gap-2 border-b-2 border-transparent px-1 font-medium whitespace-nowrap text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-foreground";

function TabLink({
  params,
  tab,
  icon: Icon,
  children,
}: {
  params: PrParams;
  /** Undefined for the overview. */
  tab?: PullRequestTab;
  icon: LucideIcon;
  children: ReactNode;
}) {
  return (
    <Link
      to="/$owner/$repo/pull/$number"
      params={params}
      search={(current) => ({ ...(tab && { tab }), ...keptSearch(current) })}
      // A tab is current whatever else is in its address; the overview has no name in it.
      activeOptions={{ exact: !tab, includeSearch: true }}
      className={TAB}
    >
      <Icon aria-hidden="true" className="size-4" />
      {children}
    </Link>
  );
}

/** Which triage a page shows, to notice when another one lands. */
const triageKey = (pr: PrDetail) =>
  pr.triage ? `${pr.triage.diff.headSha} ${pr.triage.createdAt}` : "";

function PullRequestFrame({
  latest,
  updatedAt,
  params,
  problem,
}: {
  latest: PrDetail;
  /** When `latest` arrived. */
  updatedAt: number;
  params: PrParams;
  problem: string | null;
}) {
  const { tab } = route.useSearch();
  const { data: session } = useQuery(sessionQuery);
  const viewer = session?.viewer?.login ?? null;
  const live = useLiveTriage(latest, updatedAt);

  // A triage that lands while the person reads the diff would move the
  // diff under them; it waits until they switch to it.
  const [shown, setShown] = useState(latest);
  if (shown !== latest && !(tab === "files" && triageKey(latest) !== triageKey(shown))) {
    setShown(latest);
  }
  const ready = shown !== latest;
  const pr = useMemo(
    () => (ready ? { ...shown, triageState: { ...shown.triageState, activeRun: null } } : shown),
    [ready, shown],
  );
  // The run's progress, for the header and the overview only: the diff does not need it.
  const state: TriageState = ready ? pr.triageState : live;
  const withState = useMemo(() => ({ ...pr, triageState: state }), [pr, state]);
  const comments = useCommentsOf(pr, viewer);
  const answering = useDecisionAnswering(pr, viewer, comments);

  return (
    <div
      className={cn(
        "mx-auto flex w-full flex-col gap-5",
        // A diff uses every column the window has; the other tabs are prose and lists.
        tab !== "files" && "max-w-[1440px]",
      )}
    >
      <Header pr={withState} params={params} />
      {ready && (
        <p
          role="status"
          className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-card px-3 py-2 text-[13px]"
        >
          <Sparkles aria-hidden="true" className="size-3.5 shrink-0 text-info" />
          <span className="flex-1">
            Sift's triage of this pull request is ready. It is not shown yet, so the diff stays
            where you are reading.
          </span>
          <Button variant="outline" size="sm" className="h-7" onClick={() => setShown(latest)}>
            Show the triage
          </Button>
        </p>
      )}
      {problem && (
        <Notice>
          {problem} This page is from {relativeTime(pr.fetchedAt)}.
        </Notice>
      )}
      {session?.mode === "server" && pr.withheld.includes("commits") && (
        <Notice>
          GitHub did not let Sift read this pull request's commits, so commits and checks are
          missing. Sift's GitHub App needs Contents: read, Checks: read and Commit statuses: read on
          this repository; whoever installed the App can grant them in its settings on GitHub.
        </Notice>
      )}
      <div className="flex flex-wrap items-center gap-x-5 border-b">
        <nav aria-label="Pull request" className="flex flex-wrap gap-x-5">
          <TabLink params={params} icon={List}>
            Overview
          </TabLink>
          <TabLink params={params} tab="commits" icon={GitCommitHorizontal}>
            Commits <Count n={pr.commits.length} />
          </TabLink>
          <TabLink params={params} tab="checks" icon={CircleCheck}>
            Checks <Count n={pr.checks.items.length} />
          </TabLink>
          <TabLink params={params} tab="files" icon={FileDiff}>
            Files changed <Count n={pr.changedFiles} />
          </TabLink>
        </nav>
        <div className="flex-1" />
        <LinesChanged pr={pr} />
      </div>
      <CommentsProvider value={comments}>
        <DecisionAnswers value={answering}>
          {tab === "commits" ? (
            <CommitsTab pr={pr} />
          ) : tab === "checks" ? (
            <ChecksTab pr={pr} />
          ) : tab === "files" ? (
            <FilesTab pr={pr} params={params} />
          ) : (
            <OverviewTab pr={withState} params={params} viewer={viewer} />
          )}
        </DecisionAnswers>
      </CommentsProvider>
    </div>
  );
}

function Header({ pr, params }: { pr: PrDetail; params: PrParams }) {
  return (
    <header className="flex flex-col gap-3">
      <nav
        aria-label="Breadcrumb"
        className="flex flex-wrap items-center gap-1.5 text-[13px] text-muted-foreground"
      >
        <Link to="/" className="inline-flex items-center gap-1.5 hover:text-foreground">
          <ArrowLeft aria-hidden="true" className="size-3.5" />
          Inbox
        </Link>
        <span aria-hidden="true">/</span>
        <a
          href={repoUrl(pr)}
          target="_blank"
          rel="noreferrer"
          className="[overflow-wrap:anywhere] hover:text-foreground"
        >
          {pr.repo.owner}/{pr.repo.name}
        </a>
        <span aria-hidden="true">/</span>
        <span>Pull request</span>
      </nav>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <h1 className="m-0 min-w-0 flex-[999_1_min(420px,100%)] text-[26px] leading-tight font-semibold tracking-[-0.02em] text-balance [overflow-wrap:anywhere]">
          {pr.title} <span className="font-normal text-muted-foreground">#{pr.number}</span>
        </h1>
        <div className="flex items-center gap-2">
          <Refresh pr={pr} params={params} />
          <Button variant="outline" size="sm" asChild>
            <a href={pr.url} target="_blank" rel="noreferrer">
              Open on GitHub
              <ExternalLink aria-hidden="true" className="size-3.5" />
            </a>
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-2 text-muted-foreground">
        <StatePill pr={pr} />
        <RiskBadge triage={pr.triageState} headSha={pr.head.sha} size="lg">
          <TierDetails pr={pr} params={params} state={pr.triageState} />
        </RiskBadge>
        <TriageControl pr={pr} state={pr.triageState} />
        <Labels labels={pr.labels} />
        <BranchLine pr={pr} />
        <span className="text-[13px]">updated {relativeTime(pr.updatedAt)}</span>
      </div>
    </header>
  );
}

function StatePill({ pr: { state, isDraft } }: { pr: PrDetail }) {
  const [text, style] =
    state === "merged"
      ? ["Merged", "bg-[#2563eb] text-white"]
      : state === "closed"
        ? ["Closed", "bg-[#b91c1c] text-white"]
        : isDraft
          ? ["Draft", "bg-muted text-foreground"]
          : ["Open", "bg-[#15803d] text-white"];
  return (
    <span
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium",
        style,
      )}
    >
      <span aria-hidden="true" className="contents">
        <StateIcon state={state} isDraft={isDraft} className="size-3.5 text-current" />
      </span>
      {text}
    </span>
  );
}

function BranchLine({ pr }: { pr: PrDetail }) {
  const commits = plural(pr.commits.length, "commit");
  const what =
    pr.state === "open" ? "wants to merge" : pr.state === "merged" ? "merged" : "wanted to merge";
  const ref = (name: string) => (
    <code className="rounded bg-muted px-[5px] py-px font-mono text-[12.5px]">{name}</code>
  );
  return (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-x-1">
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {pr.state === "merged" ? (
          <>
            {commits} of <Login name={pr.author.login} /> {what} into {ref(pr.base.ref)} from{" "}
            {ref(pr.head.ref)}
          </>
        ) : (
          <>
            <Login name={pr.author.login} /> {what} {commits} into {ref(pr.base.ref)} from{" "}
            {ref(pr.head.ref)}
          </>
        )}
      </span>
      <CopyButton text={pr.head.ref} label="Copy branch name" />
    </span>
  );
}

function Login({ name }: { name: string }) {
  return <span className="font-medium text-foreground">{name}</span>;
}

function LinesChanged({ pr: { additions, deletions } }: { pr: PrDetail }) {
  const total = additions + deletions;
  // Five squares, split as the lines are; a side with any lines gets at least one.
  const added =
    total === 0
      ? 0
      : Math.min(
          deletions > 0 ? 4 : 5,
          Math.max(additions > 0 ? 1 : 0, Math.round((5 * additions) / total)),
        );
  return (
    <div
      title="Lines changed"
      className="flex h-11 items-center gap-2 text-[13px] font-medium tabular-nums"
    >
      <span className="text-ok">+{additions}</span>
      <span className="text-bad">−{deletions}</span>
      <span aria-hidden="true" className="inline-flex gap-0.5">
        {[0, 1, 2, 3, 4].map((index) => (
          <span
            key={index}
            className={cn(
              "size-2 rounded-[2px]",
              total === 0 ? "bg-border" : index < added ? "bg-ok" : "bg-bad",
            )}
          />
        ))}
      </span>
    </div>
  );
}

function Refresh({ pr, params }: { pr: PrDetail; params: PrParams }) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const number = Number(params.number);
  const key = pullRequestKey(params.owner, params.repo, number);
  const refresh = async () => {
    setBusy(true);
    try {
      const repo = { owner: params.owner, name: params.repo };
      queryClient.setQueryData(key, await api.pullRequest(repo, number, true));
    } catch {
      // Shows the problem above the page.
      await queryClient.invalidateQueries({ queryKey: key });
    }
    setBusy(false);
  };
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-8"
      aria-label="Refresh from GitHub"
      title={`Refresh. Read from GitHub at ${new Date(pr.fetchedAt).toLocaleTimeString()}.`}
      disabled={busy}
      onClick={() => void refresh()}
    >
      <RefreshCw
        aria-hidden="true"
        className={cn("size-3.5", busy && "motion-safe:animate-spin")}
      />
    </Button>
  );
}
