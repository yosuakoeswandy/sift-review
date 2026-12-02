// Saved views and repositories, beside the inbox list.

import type { InboxFilters, InboxRepo, InboxResponse, SavedView } from "@sift/api-types";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CircleAlert, Plus, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { DEFAULT_FILTERS, EVERYTHING, repoName, sameFilters, toggle } from "@/lib/inbox-filters";
import { parseRepo } from "@/lib/pr-link";
import { inboxQuery, preferencesQuery } from "@/lib/queries";

const ITEM =
  "flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-[7px] text-left hover:bg-muted aria-pressed:bg-muted aria-pressed:font-medium";
const HEADING = "m-0 mb-1.5 px-2.5 text-xs font-medium text-muted-foreground";
const INPUT = "h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-[13px]";

/** A one-field form that opens in place of its button. */
function AddForm({
  button,
  placeholder,
  onSubmit,
}: {
  button: string;
  placeholder: string;
  /** Returns what is wrong with the text, or null when it was taken. */
  onSubmit: (text: string) => Promise<string | null>;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!open) {
    return (
      <button
        type="button"
        className={`${ITEM} text-muted-foreground`}
        onClick={() => setOpen(true)}
      >
        <Plus aria-hidden="true" className="size-4" />
        {button}
      </button>
    );
  }
  const close = () => {
    setOpen(false);
    setText("");
    setProblem(null);
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const wrong = await onSubmit(text.trim());
    setBusy(false);
    if (wrong === null) close();
    else setProblem(wrong);
  };
  return (
    <form className="flex flex-col gap-1.5 px-2.5 py-1" onSubmit={(event) => void submit(event)}>
      <div className="flex gap-1.5">
        <input
          autoFocus
          value={text}
          maxLength={200}
          placeholder={placeholder}
          aria-label={button}
          className={INPUT}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") close();
          }}
        />
        <Button type="submit" size="sm" variant="outline" disabled={busy || !text.trim()}>
          {busy ? "…" : "Add"}
        </Button>
      </div>
      {problem && (
        <p role="alert" className="m-0 text-xs text-bad">
          {problem}
        </p>
      )}
    </form>
  );
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

function SavedViews({
  views,
  filters,
  onChange,
}: {
  views: SavedView[];
  filters: InboxFilters;
  onChange: (filters: InboxFilters) => void;
}) {
  const queryClient = useQueryClient();
  const setViews = (change: (views: SavedView[]) => SavedView[]) =>
    queryClient.setQueryData(preferencesQuery.queryKey, (old) =>
      old ? { ...old, views: change(old.views) } : old,
    );
  const remove = useMutation({
    mutationFn: (view: SavedView) => api.deleteView(view.id),
    onSuccess: (_, view) => setViews((old) => old.filter((other) => other.id !== view.id)),
  });
  const builtIn = [
    { name: "Default", filters: DEFAULT_FILTERS },
    { name: "Everything", filters: EVERYTHING },
  ];

  return (
    <nav aria-label="Saved views">
      <h2 className={HEADING}>Saved views</h2>
      <div className="flex flex-col gap-0.5">
        {builtIn.map((view) => (
          <button
            key={view.name}
            type="button"
            className={ITEM}
            aria-pressed={sameFilters(view.filters, filters)}
            onClick={() => onChange(view.filters)}
          >
            {view.name}
          </button>
        ))}
        {views.map((view) => (
          <div key={view.id} className="group relative">
            <button
              type="button"
              className={`${ITEM} pr-9 [overflow-wrap:anywhere]`}
              aria-pressed={sameFilters(view.filters, filters)}
              onClick={() => onChange(view.filters)}
            >
              {view.name}
            </button>
            <Button
              variant="ghost"
              size="icon"
              className="absolute top-1 right-1 size-7 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
              aria-label={`Delete view ${view.name}`}
              title="Delete view"
              onClick={() => remove.mutate(view)}
            >
              <X aria-hidden="true" className="size-3.5" />
            </Button>
          </div>
        ))}
        {remove.isError && (
          <p role="alert" className="m-0 px-2.5 text-xs text-bad">
            {message(remove.error)}
          </p>
        )}
        <AddForm
          button="Save current filters"
          placeholder="Name of the view"
          onSubmit={async (name) => {
            if (builtIn.some((view) => view.name.toLowerCase() === name.toLowerCase())) {
              return "That name is taken.";
            }
            try {
              const saved = await api.saveView({ name: name.slice(0, 60), filters });
              setViews((old) => [...old.filter((other) => other.id !== saved.id), saved]);
              return null;
            } catch (error) {
              return message(error);
            }
          }}
        />
      </div>
    </nav>
  );
}

function Repos({
  repos,
  filters,
  onChange,
}: {
  repos: InboxRepo[];
  filters: InboxFilters;
  onChange: (filters: InboxFilters) => void;
}) {
  const queryClient = useQueryClient();
  const setInbox = (inbox: InboxResponse) => queryClient.setQueryData(inboxQuery.queryKey, inbox);
  const untrack = useMutation({ mutationFn: api.untrackRepo, onSuccess: setInbox });

  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className={HEADING}>Repos</legend>
      <div className="flex flex-col gap-0.5">
        {repos.map((repo) => {
          const name = repoName(repo);
          return (
            <div key={name} className="group relative">
              <label className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 pr-9 hover:bg-muted">
                <input
                  type="checkbox"
                  className="m-0 size-4 shrink-0 accent-primary"
                  checked={!filters.hiddenRepos.includes(name)}
                  onChange={() =>
                    onChange({ ...filters, hiddenRepos: toggle(filters.hiddenRepos, name) })
                  }
                />
                <span className="min-w-0 truncate" title={name}>
                  {repo.name}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {repo.openPullRequests}
                </span>
                {repo.error && (
                  <span title={repo.error}>
                    <CircleAlert
                      role="img"
                      aria-label={repo.error}
                      className="size-3.5 text-warn"
                    />
                  </span>
                )}
              </label>
              {repo.tracked && (
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute top-0.5 right-1 size-7 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100"
                  aria-label={`Stop showing all pull requests of ${name}`}
                  title="Stop showing all its pull requests"
                  disabled={untrack.isPending}
                  onClick={() => untrack.mutate(repo)}
                >
                  <X aria-hidden="true" className="size-3.5" />
                </Button>
              )}
            </div>
          );
        })}
        {untrack.isError && (
          <p role="alert" className="m-0 px-2.5 text-xs text-bad">
            {message(untrack.error)}
          </p>
        )}
        <AddForm
          button="Add a repository"
          placeholder="owner/name"
          onSubmit={async (text) => {
            const repo = parseRepo(text);
            if (!repo) return "Write it as owner/name.";
            try {
              setInbox(await api.trackRepo(repo));
              return null;
            } catch (error) {
              return message(error);
            }
          }}
        />
      </div>
    </fieldset>
  );
}

export function InboxSidebar(props: {
  views: SavedView[];
  repos: InboxRepo[];
  filters: InboxFilters;
  onChange: (filters: InboxFilters) => void;
}) {
  return (
    <aside className="flex w-full shrink-0 flex-col gap-7 md:w-60">
      <SavedViews {...props} />
      <Repos {...props} />
    </aside>
  );
}
