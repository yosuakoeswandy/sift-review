// Filtering, sorting and grouping of the inbox. Pure functions on the rows the
// server sends, so that changing a filter needs no request.

import type { InboxFilters, InboxRow, RepoRef, ReviewFilter } from "@sift/api-types";

export const EVERYTHING: InboxFilters = {
  search: "",
  hiddenRepos: [],
  authors: [],
  excludedAuthors: [],
  labels: [],
  reviews: [],
  assignees: [],
  hideDrafts: false,
  sort: "updated-desc",
  group: "involvement",
};

/** What the inbox shows before the person has changed anything. */
export const DEFAULT_FILTERS: InboxFilters = { ...EVERYTHING, hideDrafts: true };

export const REVIEW_LABELS: Record<ReviewFilter, string> = {
  "needs-your-review": "Needs your review",
  "reviewed-by-you": "Reviewed by you",
  none: "No review yet",
  approved: "Approved",
  "changes-requested": "Changes requested",
};

export const SORT_LABELS: Record<InboxFilters["sort"], string> = {
  "updated-desc": "Recently updated",
  "updated-asc": "Least recently updated",
  "risk-desc": "Highest risk",
};

export const GROUP_LABELS: Record<InboxFilters["group"], string> = {
  none: "No grouping",
  involvement: "Your role",
  repo: "Repos",
};

export const repoName = (repo: RepoRef) => `${repo.owner}/${repo.name}`;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The groups of "Your role", in the order they are shown. */
const PARTS = [
  "Need your review",
  "My PRs",
  "Assigned to you",
  "Reviewed by you",
  "Other pull requests",
] as const;

/**
 * What the person has to do with a pull request, the most pressing part first.
 * The review filter uses this too, so that "Needs your review" means the same in both.
 */
export function partIn({ involvement }: InboxRow): (typeof PARTS)[number] {
  if (involvement.authored) return "My PRs";
  if (involvement.reviewRequested) return "Need your review";
  if (involvement.assigned) return "Assigned to you";
  if (involvement.reviewed) return "Reviewed by you";
  return "Other pull requests";
}

function matchesReview(row: InboxRow, filter: ReviewFilter): boolean {
  switch (filter) {
    case "none":
      return row.reviews.approvedBy.length === 0 && row.reviews.changesRequestedBy.length === 0;
    case "approved":
      return row.reviews.approvedBy.length > 0;
    case "changes-requested":
      return row.reviews.changesRequestedBy.length > 0;
    case "needs-your-review":
      return partIn(row) === "Need your review";
    case "reviewed-by-you":
      return row.involvement.reviewed;
  }
}

function matchesSearch(row: InboxRow, search: string): boolean {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const text = [
    row.title,
    repoName(row.repo),
    `#${row.number}`,
    row.author.login,
    row.headRef,
    ...row.labels.map((label) => label.name),
  ]
    .join("\n")
    .toLowerCase();
  return words.every((word) => text.includes(word));
}

export function matches(row: InboxRow, filters: InboxFilters): boolean {
  const { login } = row.author;
  if (filters.hideDrafts && row.isDraft) return false;
  if (filters.hiddenRepos.some((repo) => same(repo, repoName(row.repo)))) return false;
  if (filters.authors.length > 0 && !filters.authors.some((a) => same(a, login))) return false;
  if (filters.excludedAuthors.some((a) => same(a, login))) return false;
  if (
    filters.labels.length > 0 &&
    !row.labels.some((label) => filters.labels.some((name) => same(name, label.name)))
  ) {
    return false;
  }
  if (filters.reviews.length > 0 && !filters.reviews.some((r) => matchesReview(row, r))) {
    return false;
  }
  if (
    filters.assignees.length > 0 &&
    !row.assignees.some((user) => filters.assignees.some((a) => same(a, user.login)))
  ) {
    return false;
  }
  return matchesSearch(row, filters.search);
}

const RISK_RANK = { high: 3, medium: 2, low: 1 };

function compare(a: InboxRow, b: InboxRow, sort: InboxFilters["sort"]): number {
  const newestFirst = Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
  if (sort === "updated-desc") return newestFirst;
  if (sort === "updated-asc") return -newestFirst;
  const rank = (row: InboxRow) => (row.triage.summary ? RISK_RANK[row.triage.summary.tier] : 0);
  return rank(b) - rank(a) || newestFirst;
}

export interface InboxSection {
  /** Null when the list is not grouped. */
  title: string | null;
  rows: InboxRow[];
}

/** The list to show: filtered, sorted and grouped, without empty groups. */
export function inboxSections(rows: InboxRow[], filters: InboxFilters): InboxSection[] {
  const shown = rows
    .filter((row) => matches(row, filters))
    .sort((a, b) => compare(a, b, filters.sort));
  if (filters.group === "none") return shown.length > 0 ? [{ title: null, rows: shown }] : [];

  const sections = new Map<string, InboxRow[]>();
  if (filters.group === "involvement") {
    // In this order, whatever comes first in the list.
    for (const title of PARTS) sections.set(title, []);
  }
  for (const row of shown) {
    const title = filters.group === "repo" ? repoName(row.repo) : partIn(row);
    const section = sections.get(title);
    if (section) section.push(row);
    else sections.set(title, [row]);
  }
  return [...sections]
    .filter(([, sectionRows]) => sectionRows.length > 0)
    .map(([title, sectionRows]) => ({ title, rows: sectionRows }));
}

/** A filter that is on, in words, and the filters without it. */
export interface FilterChip {
  label: string;
  without: InboxFilters;
}

export function filterChips(filters: InboxFilters): FilterChip[] {
  const list = (
    key: "authors" | "excludedAuthors" | "labels" | "assignees",
    label: (value: string) => string,
  ): FilterChip[] =>
    filters[key].map((value) => ({
      label: label(value),
      without: { ...filters, [key]: filters[key].filter((other) => other !== value) },
    }));
  return [
    ...(filters.hideDrafts
      ? [{ label: "not a draft", without: { ...filters, hideDrafts: false } }]
      : []),
    ...list("authors", (login) => `author is ${login}`),
    ...list("excludedAuthors", (login) => `author is not ${login}`),
    ...list("labels", (name) => `label is ${name}`),
    ...filters.reviews.map((review) => ({
      label: REVIEW_LABELS[review].toLowerCase(),
      without: { ...filters, reviews: filters.reviews.filter((other) => other !== review) },
    })),
    ...list("assignees", (login) => `assigned to ${login}`),
  ];
}

/** Everything but what is searched for and how the list is arranged. */
export function clearFilters(filters: InboxFilters): InboxFilters {
  return { ...EVERYTHING, search: filters.search, sort: filters.sort, group: filters.group };
}

export function toggle<T>(values: readonly T[], value: T): T[] {
  return values.includes(value) ? values.filter((other) => other !== value) : [...values, value];
}

/** True when both filter the same way, in whatever order values were added. */
export function sameFilters(a: InboxFilters, b: InboxFilters): boolean {
  const key = (filters: InboxFilters) =>
    JSON.stringify(
      Object.entries(filters)
        .map(([name, value]) => [name, Array.isArray(value) ? [...value].sort() : value] as const)
        .sort(([x], [y]) => (x < y ? -1 : 1)),
    );
  return key(a) === key(b);
}

/** Distinct values in the order of the alphabet, ignoring case. */
export function distinct(values: string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
}
