// The query string of a pull request page. A reload or a shared link shows the same.

import type { DiffChoice, ShownDiff } from "@/lib/pr-view";

/** The tabs beside the overview, as they are in the address: "?tab=files". */
export const PULL_REQUEST_TABS = ["commits", "checks", "files"] as const;
export type PullRequestTab = (typeof PULL_REQUEST_TABS)[number];

export const FILES_VIEWS = ["files", "walkthrough"] as const;
export type FilesViewName = (typeof FILES_VIEWS)[number];

export interface PullRequestSearch {
  tab?: PullRequestTab;
  /** How Files changed is arranged; file order without it. Kept while on another tab. */
  view?: FilesViewName;
  /** Unified without it. Kept while on another tab. */
  layout?: "split";
  /** The diff that was triaged, when that is not the current one. Only in Files changed. */
  diff?: "triaged";
}

export function parsePullRequestSearch(search: Record<string, unknown>): PullRequestSearch {
  const tab = PULL_REQUEST_TABS.find((known) => known === search.tab);
  const view = FILES_VIEWS.find((known) => known === search.view);
  return {
    ...(tab && { tab }),
    ...(view && { view }),
    ...(search.layout === "split" && { layout: "split" }),
    ...(tab === "files" && search.diff === "triaged" && { diff: "triaged" }),
  };
}

/** What a link to another tab keeps. */
export function keptSearch({ view, layout }: PullRequestSearch): PullRequestSearch {
  return { ...(view && { view }), ...(layout && { layout }) };
}

/** The address of a place in Files changed. */
export function filesSearch(
  { view, layout }: PullRequestSearch,
  {
    diff = "current",
    keepView = false,
  }: {
    diff?: DiffChoice;
    /** Stay in the view of before. Otherwise in file order, where every place is. */
    keepView?: boolean;
  } = {},
): PullRequestSearch {
  return {
    tab: "files",
    ...(keepView && view && { view }),
    ...(layout && { layout }),
    ...(diff === "triaged" && { diff }),
  };
}

/** The view to show: file order, unless the address asks for the walkthrough and there is one. */
export function filesView(
  { view }: PullRequestSearch,
  { walkthroughUnavailable }: ShownDiff,
): FilesViewName {
  return view === "walkthrough" && walkthroughUnavailable === null ? "walkthrough" : "files";
}
