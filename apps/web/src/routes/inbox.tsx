// The inbox: the pull requests that involve the person.

import type { InboxFilters, InboxResponse } from "@sift/api-types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { LoaderCircle, RefreshCw, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import { InboxRow } from "@/components/inbox/inbox-row";
import { ChoiceMenu, FilterMenu } from "@/components/inbox/menus";
import { InboxSidebar } from "@/components/inbox/sidebar";
import { Notice, Problem } from "@/components/problem";
import { ProviderState } from "@/components/provider-state";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { plural, relativeTime } from "@/lib/format";
import {
  clearFilters,
  DEFAULT_FILTERS,
  distinct,
  filterChips,
  GROUP_LABELS,
  inboxSections,
  REVIEW_LABELS,
  SORT_LABELS,
  toggle,
} from "@/lib/inbox-filters";
import { parsePrLink } from "@/lib/pr-link";
import { inboxQuery, preferencesQuery, settingsQuery, useInbox } from "@/lib/queries";
import { cn } from "@/lib/utils";

let saveTimer: ReturnType<typeof setTimeout> | undefined;

/** The filters of this session, saved shortly after each change so the next session starts with them. */
function useFilters(): [InboxFilters, (filters: InboxFilters) => void] {
  const queryClient = useQueryClient();
  const { data } = useQuery(preferencesQuery);
  const setFilters = (filters: InboxFilters) => {
    queryClient.setQueryData(preferencesQuery.queryKey, (old) =>
      old ? { ...old, filters } : { filters, views: [] },
    );
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      api.saveInboxFilters(filters).catch((error: unknown) => {
        console.error("The inbox filters were not saved.", error);
      });
    }, 400);
  };
  return [data?.filters ?? DEFAULT_FILTERS, setFilters];
}

/** The current time, updated so that "3 minutes ago" stays true. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function InboxPage() {
  const inbox = useInbox();
  const preferences = useQuery(preferencesQuery);
  if (inbox.data && (preferences.data || preferences.isError)) {
    return <Inbox inbox={inbox.data} problem={inbox.error?.message ?? null} />;
  }
  if (inbox.isError) {
    return <Problem error={inbox.error} retry={() => void inbox.refetch()} />;
  }
  return <p className="text-[13px] text-muted-foreground">Loading…</p>;
}

function Inbox({ inbox, problem }: { inbox: InboxResponse; problem: string | null }) {
  const [filters, setFilters] = useFilters();
  const views = useQuery(preferencesQuery).data?.views ?? [];
  const now = useNow();
  const { rows, viewer } = inbox;
  const link = parsePrLink(filters.search);
  const effective = link ? { ...filters, search: "" } : filters;
  const sections = inboxSections(rows, effective);
  const shown = sections.reduce((sum, section) => sum + section.rows.length, 0);
  const analyzing = rows.filter((row) => row.triage.activeRun).length;
  const chips = filterChips(filters);
  // A chosen value stays in its menu when no row has it any more.
  const options = (values: string[], chosen: string[]) =>
    distinct([...values, ...chosen]).map((value) => ({ value, label: value }));

  return (
    <div className="flex flex-col gap-6 md:flex-row">
      <InboxSidebar views={views} repos={inbox.repos} filters={filters} onChange={setFilters} />
      <div className="flex min-w-0 flex-1 flex-col gap-4 md:border-l md:pl-6">
        <section aria-label="Filters" className="flex flex-wrap items-center gap-2">
          <SearchBox filters={filters} onChange={setFilters} />
          <FilterMenu
            label="Author"
            options={options(
              rows.map((row) => row.author.login),
              [...filters.authors, ...filters.excludedAuthors],
            )}
            selected={filters.authors}
            onToggle={(login) =>
              setFilters({
                ...filters,
                authors: toggle(filters.authors, login),
                excludedAuthors: filters.excludedAuthors.filter((other) => other !== login),
              })
            }
            excluded={filters.excludedAuthors}
            onToggleExcluded={(login) =>
              setFilters({
                ...filters,
                excludedAuthors: toggle(filters.excludedAuthors, login),
                authors: filters.authors.filter((other) => other !== login),
              })
            }
          />
          <FilterMenu
            label="Label"
            options={options(
              rows.flatMap((row) => row.labels.map((label) => label.name)),
              filters.labels,
            )}
            selected={filters.labels}
            onToggle={(name) => setFilters({ ...filters, labels: toggle(filters.labels, name) })}
          />
          <FilterMenu
            label="Reviews"
            options={Object.entries(REVIEW_LABELS).map(([value, label]) => ({ value, label }))}
            selected={filters.reviews}
            onToggle={(value) =>
              setFilters({
                ...filters,
                reviews: toggle(filters.reviews, value as InboxFilters["reviews"][number]),
              })
            }
          />
          <FilterMenu
            label="Assignee"
            options={options(
              rows.flatMap((row) => row.assignees.map((user) => user.login)),
              filters.assignees,
            )}
            selected={filters.assignees}
            onToggle={(login) =>
              setFilters({ ...filters, assignees: toggle(filters.assignees, login) })
            }
          />
          <ChoiceMenu
            label="Sort"
            labels={SORT_LABELS}
            value={filters.sort}
            onChange={(sort) => setFilters({ ...filters, sort })}
          />
        </section>

        {link && (
          <p className="m-0 text-[13px]">
            <Link
              to="/$owner/$repo/pull/$number"
              params={{ owner: link.owner, repo: link.repo, number: String(link.number) }}
              className="font-medium underline underline-offset-[3px]"
            >
              Open {link.owner}/{link.repo} #{link.number}
            </Link>
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {chips.map(({ label, without }) => (
            <span
              key={label}
              className="inline-flex h-[26px] items-center gap-0.5 rounded-md bg-muted pr-1 pl-2.5 text-[13px]"
            >
              {label}
              <button
                type="button"
                aria-label={`Remove filter: ${label}`}
                className="grid size-5 cursor-pointer place-items-center rounded text-muted-foreground hover:text-foreground"
                onClick={() => setFilters(without)}
              >
                <X aria-hidden="true" className="size-3" />
              </button>
            </span>
          ))}
          {!filters.hideDrafts && (
            <Button
              variant="outline"
              className="h-[26px] border-dashed px-2.5 text-[13px] font-normal"
              onClick={() => setFilters({ ...filters, hideDrafts: true })}
            >
              Hide drafts
            </Button>
          )}
          {(chips.length > 0 || filters.hiddenRepos.length > 0) && (
            <Button variant="link" onClick={() => setFilters(clearFilters(filters))}>
              Clear filters
            </Button>
          )}
          <span className="ml-auto text-[13px] text-muted-foreground">
            Filters are remembered for your next session
          </span>
        </div>

        <TriageUnavailable />

        {(problem ?? inbox.syncError) && (
          <Notice>
            {problem ?? inbox.syncError?.error}{" "}
            {inbox.syncedAt
              ? `This list is from ${relativeTime(inbox.syncedAt, now)}.`
              : "There is nothing to show yet."}
          </Notice>
        )}

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="m-0 text-lg font-semibold tracking-[-0.015em]">
            {plural(shown, "pull request")}
          </h1>
          {analyzing > 0 && (
            <span
              role="status"
              className="inline-flex items-center gap-[5px] text-[13px] text-muted-foreground"
            >
              <LoaderCircle aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />
              Sift is analyzing {analyzing}
            </span>
          )}
          <SyncState inbox={inbox} now={now} />
          <div className="ml-auto">
            <ChoiceMenu
              label="Group by"
              showValue
              labels={GROUP_LABELS}
              value={filters.group}
              onChange={(group) => setFilters({ ...filters, group })}
            />
          </div>
        </div>

        {shown === 0 && <Empty inbox={inbox} />}
        <div className="flex flex-col gap-6">
          {sections.map((section) => (
            <section key={section.title ?? ""}>
              {section.title && (
                <div className="flex items-center gap-2 px-0.5 pb-2">
                  <h2 className="m-0 text-[13px] font-medium text-muted-foreground">
                    {section.title}
                  </h2>
                  <span className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums">
                    {section.rows.length}
                  </span>
                </div>
              )}
              <div className="overflow-hidden rounded-lg border bg-card">
                {section.rows.map((row) => (
                  <InboxRow key={row.url} row={row} viewer={viewer} now={now} />
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Once, above the list, when the agent tool cannot run; not on every row. */
function TriageUnavailable() {
  const queryClient = useQueryClient();
  const { data } = useQuery(settingsQuery);
  const [busy, setBusy] = useState(false);
  const check = data?.check;
  if (!data || !check || check.ok) return null;
  const again = async () => {
    setBusy(true);
    try {
      queryClient.setQueryData(settingsQuery.queryKey, await api.settings(true));
    } catch {
      await queryClient.invalidateQueries({ queryKey: settingsQuery.queryKey });
    }
    setBusy(false);
  };
  return (
    <section
      aria-label="Triage cannot run"
      className="flex flex-col gap-2 rounded-lg border border-bad/40 bg-bad-bg px-3.5 py-3 text-[13px]"
    >
      <h2 className="m-0 text-[14px] font-semibold text-bad">
        Sift cannot triage pull requests right now
      </h2>
      <ProviderState label={data.providerLabel} check={check} />
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" className="h-7" disabled={busy} onClick={again}>
          <RefreshCw
            aria-hidden="true"
            className={cn("size-3.5", busy && "motion-safe:animate-spin")}
          />
          Check again
        </Button>
        <Link to="/settings" className="underline underline-offset-[3px]">
          Settings
        </Link>
      </div>
    </section>
  );
}

function SearchBox({
  filters,
  onChange,
}: {
  filters: InboxFilters;
  onChange: (filters: InboxFilters) => void;
}) {
  const navigate = useNavigate();
  return (
    <form
      role="search"
      className="relative min-w-60 flex-1"
      onSubmit={(event) => {
        event.preventDefault();
        const link = parsePrLink(filters.search);
        if (!link) return;
        // The link is not something to find in the list next time.
        onChange({ ...filters, search: "" });
        void navigate({
          to: "/$owner/$repo/pull/$number",
          params: { owner: link.owner, repo: link.repo, number: String(link.number) },
        });
      }}
    >
      <Search
        aria-hidden="true"
        className="absolute top-2.5 left-[11px] size-4 text-muted-foreground"
      />
      <input
        type="search"
        aria-label="Search pull requests or paste a GitHub link"
        placeholder="Search pull requests or paste a GitHub link"
        value={filters.search}
        maxLength={500}
        className="h-9 w-full rounded-md border border-input bg-background pr-3 pl-[34px] placeholder:text-muted-foreground"
        onChange={(event) => onChange({ ...filters, search: event.target.value })}
      />
    </form>
  );
}

function SyncState({ inbox, now }: { inbox: InboxResponse; now: number }) {
  const queryClient = useQueryClient();
  const [asking, setAsking] = useState(false);
  const busy = asking || inbox.syncing;
  const refresh = async () => {
    setAsking(true);
    try {
      queryClient.setQueryData(inboxQuery.queryKey, await api.syncInbox("asked"));
    } catch {
      await queryClient.invalidateQueries({ queryKey: inboxQuery.queryKey });
    }
    setAsking(false);
  };
  return (
    <span className="inline-flex items-center gap-1 text-[13px] text-muted-foreground">
      <span role="status">
        {busy
          ? "Reading from GitHub…"
          : inbox.syncedAt
            ? `From GitHub ${relativeTime(inbox.syncedAt, now)}`
            : ""}
      </span>
      <Button
        variant="ghost"
        size="icon"
        className="size-7"
        aria-label="Refresh from GitHub"
        title="Refresh from GitHub"
        disabled={busy}
        onClick={() => void refresh()}
      >
        <RefreshCw
          aria-hidden="true"
          className={cn("size-3.5", busy && "motion-safe:animate-spin")}
        />
      </Button>
    </span>
  );
}

function Empty({ inbox }: { inbox: InboxResponse }) {
  const text =
    inbox.rows.length > 0
      ? "No pull request matches the filters."
      : inbox.syncedAt === null
        ? inbox.syncError
          ? "Nothing has been read from GitHub yet."
          : "Reading your pull requests from GitHub…"
        : "No open pull request involves you. Add a repository to see all of its pull requests, or paste a GitHub link above.";
  return (
    <p className="m-0 rounded-lg border border-dashed px-3.5 py-6 text-center text-muted-foreground">
      {text}
    </p>
  );
}
