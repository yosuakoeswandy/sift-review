// What the pages read from the local server, and how it is kept current.

import type { PrDetail, TriageState } from "@sift/api-types";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api } from "@/lib/api";

/** The server reads GitHub every few minutes; this only picks up what it has. */
const INBOX_POLL_MS = 20_000;
/** While a refresh runs, its result is wanted as soon as it is there. */
const SYNCING_POLL_MS = 1_500;
const PULL_REQUEST_POLL_MS = 30_000;
/** While a triage run is active, the page and the inbox follow it closely; this reads only Sift's own data. */
const RUN_POLL_MS = 1_500;

export const sessionQuery = queryOptions({
  queryKey: ["session"],
  queryFn: api.session,
  refetchInterval: (query) => (query.state.data?.viewer ? false : 15_000),
});

export const inboxQuery = queryOptions({
  queryKey: ["inbox"],
  queryFn: api.inbox,
  refetchInterval: (query) => {
    const data = query.state.data;
    if (data?.syncing) return SYNCING_POLL_MS;
    return data?.rows.some((row) => row.triage.activeRun) ? RUN_POLL_MS : INBOX_POLL_MS;
  },
});

/** Settings and whether the agent tool can run. The server checks the tool at most every ten minutes. */
export const settingsQuery = queryOptions({
  queryKey: ["settings"],
  queryFn: () => api.settings(),
  staleTime: 60_000,
  refetchInterval: 5 * 60_000,
});

export const triageQueueQuery = queryOptions({
  queryKey: ["triage-queue"],
  queryFn: api.triageQueue,
  refetchInterval: (query) => ((query.state.data?.runs.length ?? 0) > 0 ? RUN_POLL_MS : 15_000),
});

export const preferencesQuery = queryOptions({
  queryKey: ["inbox-preferences"],
  queryFn: api.inboxPreferences,
  // This page is the only writer; reading again could undo a change that is still being saved.
  staleTime: Infinity,
});

export const pullRequestKey = (owner: string, repo: string, number: number) =>
  ["pull-request", `${owner}/${repo}`.toLowerCase(), number] as const;

/** One pull request, read from GitHub again every half minute and when the window regains focus. */
export function usePullRequest(owner: string, repo: string, number: number) {
  return useQuery({
    queryKey: pullRequestKey(owner, repo, number),
    queryFn: () => api.pullRequest({ owner, name: repo }, number),
    refetchInterval: PULL_REQUEST_POLL_MS,
    staleTime: 10_000,
  });
}

const triageKey = (owner: string, repo: string, number: number) =>
  [...pullRequestKey(owner, repo, number), "triage"] as const;

const sameRun = (a: TriageState, b: TriageState) =>
  a.activeRun?.id === b.activeRun?.id && a.lastRun?.id === b.lastRun?.id;

/**
 * Where triage of the page's pull request stands. While the page shows an
 * active run this asks the server every second and a half, for the run's
 * phase, and reads the whole page again when the run moves on or ends, so a
 * new triage shows without a reload.
 * @param pageUpdatedAt when the page's data arrived
 */
export function useLiveTriage(pr: PrDetail, pageUpdatedAt: number): TriageState {
  const { owner, name } = pr.repo;
  const queryClient = useQueryClient();
  const active = pr.triageState.activeRun !== null;
  const live = useQuery({
    queryKey: triageKey(owner, name, pr.number),
    queryFn: () => api.triageState(pr.repo, pr.number),
    enabled: active,
    refetchInterval: RUN_POLL_MS,
  });
  // An answer from before the page's data says nothing new.
  const latest = active && live.data && live.dataUpdatedAt > pageUpdatedAt ? live.data : null;
  const changed = latest !== null && !sameRun(latest, pr.triageState);
  const at = live.dataUpdatedAt;
  useEffect(() => {
    if (!changed) return;
    void queryClient.invalidateQueries({
      queryKey: pullRequestKey(owner, name, pr.number),
      exact: true,
    });
  }, [changed, at, queryClient, owner, name, pr.number]);
  // Until the page is read again, its own run stays on show.
  return latest?.activeRun ? { ...pr.triageState, activeRun: latest.activeRun } : pr.triageState;
}

/** Put a triage state the server answered with into the page's data. */
export function useSetTriageState(pr: PrDetail): (state: TriageState) => void {
  const queryClient = useQueryClient();
  const { owner, name } = pr.repo;
  return (state) => {
    queryClient.setQueryData(triageKey(owner, name, pr.number), state);
    queryClient.setQueryData<PrDetail>(pullRequestKey(owner, name, pr.number), (old) =>
      old ? { ...old, triageState: { ...old.triageState, ...state } } : old,
    );
    void queryClient.invalidateQueries({
      queryKey: pullRequestKey(owner, name, pr.number),
      exact: true,
    });
  };
}

/** The inbox. Asks for a refresh from GitHub when the page opens and when the window regains focus. */
export function useInbox() {
  const queryClient = useQueryClient();
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      api.syncInbox("automatic").then(
        (inbox) => queryClient.setQueryData(inboxQuery.queryKey, inbox),
        () => {
          // The inbox query reports the same problem.
        },
      );
    };
    refresh();
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [queryClient]);
  return useQuery(inboxQuery);
}
