import type { InboxRow, RiskTier } from "@sift/api-types";
import { describe, expect, it } from "vitest";
import {
  clearFilters,
  DEFAULT_FILTERS,
  EVERYTHING,
  filterChips,
  inboxSections,
  sameFilters,
  toggle,
} from "../src/lib/inbox-filters";

const user = (login: string) => ({ login, avatarUrl: null });

const NONE = { authored: false, reviewRequested: false, assigned: false, reviewed: false };

function row(number: number, over: Partial<InboxRow> = {}, tier?: RiskTier): InboxRow {
  return {
    repo: { owner: "acme", name: "shop" },
    number,
    title: `Pull request ${number}`,
    url: `https://github.com/acme/shop/pull/${number}`,
    state: "open",
    isDraft: false,
    author: user("mira-k"),
    labels: [],
    headRef: "branch",
    headSha: "h",
    baseRef: "main",
    updatedAt: `2026-11-${String(number).padStart(2, "0")}T00:00:00Z`,
    checks: { total: 0, passed: 0, failed: 0, pending: 0, items: [] },
    reviews: { approvedBy: [], changesRequestedBy: [], requestedReviewers: [] },
    assignees: [],
    unresolvedThreads: 0,
    mergeable: "unknown",
    involvement: NONE,
    triage: {
      summary: tier
        ? {
            headSha: "h",
            tier,
            headline: "",
            files: { mustRead: 0, worthALook: 0, skimOrSkip: 0 },
            decisions: 0,
            hasWalkthrough: false,
            createdAt: "2026-11-01T00:00:00Z",
          }
        : null,
      stale: false,
      activeRun: null,
      lastRun: null,
    },
    decisions: null,
    ...over,
  };
}

const FLAT = { ...EVERYTHING, group: "none" as const };
const numbers = (rows: InboxRow[], filters = FLAT) =>
  inboxSections(rows, filters).flatMap((section) => section.rows.map((r) => r.number));

describe("inbox filters", () => {
  const rows = [
    row(1, { isDraft: true }),
    row(2, { author: user("renovate"), labels: [{ name: "Dependencies", color: "fff" }] }),
    row(3, { repo: { owner: "acme", name: "web" }, assignees: [user("dnovak")] }),
    row(4, {
      reviews: { approvedBy: [user("x")], changesRequestedBy: [], requestedReviewers: [] },
      involvement: { ...NONE, reviewRequested: true },
    }),
  ];

  it("show everything, newest first", () => {
    expect(numbers(rows)).toEqual([4, 3, 2, 1]);
    expect(numbers(rows, { ...FLAT, sort: "updated-asc" })).toEqual([1, 2, 3, 4]);
  });

  it("each narrow the list", () => {
    expect(numbers(rows, { ...FLAT, hideDrafts: true })).toEqual([4, 3, 2]);
    expect(numbers(rows, { ...FLAT, hiddenRepos: ["acme/web"] })).toEqual([4, 2, 1]);
    expect(numbers(rows, { ...FLAT, authors: ["renovate"] })).toEqual([2]);
    expect(numbers(rows, { ...FLAT, excludedAuthors: ["renovate"] })).toEqual([4, 3, 1]);
    expect(numbers(rows, { ...FLAT, labels: ["dependencies"] })).toEqual([2]);
    expect(numbers(rows, { ...FLAT, assignees: ["dnovak"] })).toEqual([3]);
    expect(numbers(rows, { ...FLAT, reviews: ["approved"] })).toEqual([4]);
    expect(numbers(rows, { ...FLAT, reviews: ["none"] })).toEqual([3, 2, 1]);
    expect(numbers(rows, { ...FLAT, reviews: ["needs-your-review", "changes-requested"] })).toEqual(
      [4],
    );
    expect(numbers(rows, { ...FLAT, search: "WEB 3" })).toEqual([3]);
    expect(numbers(rows, { ...FLAT, search: "#4" })).toEqual([4]);
  });

  it("put the highest risk first and untriaged pull requests last", () => {
    const tiers = [row(1, {}, "low"), row(2), row(3, {}, "high"), row(4, {}, "medium")];
    expect(numbers(tiers, { ...FLAT, sort: "risk-desc" })).toEqual([3, 4, 1, 2]);
  });

  it("group by involvement, in a fixed order, without empty groups", () => {
    const own = { ...NONE, authored: true, assigned: true };
    const sections = inboxSections([...rows, row(5, { involvement: own })], EVERYTHING);
    expect(sections.map((s) => [s.title, s.rows.map((r) => r.number)])).toEqual([
      ["Need your review", [4]],
      ["My PRs", [5]],
      ["Other pull requests", [3, 2, 1]],
    ]);
    expect(inboxSections([], EVERYTHING)).toEqual([]);
    expect(inboxSections([], FLAT)).toEqual([]);
  });

  it("have a group for every way of being involved, and filters that agree with them", () => {
    const all = [
      row(1, { involvement: { ...NONE, assigned: true, reviewed: true } }),
      row(2, { involvement: { ...NONE, reviewed: true } }),
      // Asked to review again.
      row(3, { involvement: { ...NONE, reviewed: true, reviewRequested: true, assigned: true } }),
      row(4, { involvement: { ...NONE, assigned: true } }),
      row(5),
    ];
    const groups = inboxSections(all, EVERYTHING).map((s) => [
      s.title,
      s.rows.map((r) => r.number),
    ]);
    expect(groups).toEqual([
      ["Need your review", [3]],
      ["Assigned to you", [4, 1]],
      ["Reviewed by you", [2]],
      ["Other pull requests", [5]],
    ]);
    expect(numbers(all, { ...FLAT, reviews: ["needs-your-review"] })).toEqual([3]);
    expect(numbers(all, { ...FLAT, reviews: ["reviewed-by-you"] })).toEqual([3, 2, 1]);
  });

  it("group by repository", () => {
    const sections = inboxSections(rows, { ...FLAT, group: "repo" });
    expect(sections.map((s) => s.title)).toEqual(["acme/shop", "acme/web"]);
  });

  it("are listed as chips that each remove one", () => {
    const filters = {
      ...DEFAULT_FILTERS,
      excludedAuthors: ["renovate"],
      reviews: ["none" as const],
    };
    const chips = filterChips(filters);
    expect(chips.map((chip) => chip.label)).toEqual([
      "not a draft",
      "author is not renovate",
      "no review yet",
    ]);
    expect(chips[1]?.without).toEqual({ ...filters, excludedAuthors: [] });
  });

  it("keep the arrangement when cleared", () => {
    const filters = {
      ...DEFAULT_FILTERS,
      search: "x",
      sort: "risk-desc" as const,
      labels: ["bug"],
    };
    expect(clearFilters(filters)).toEqual({ ...EVERYTHING, search: "x", sort: "risk-desc" });
  });

  it("are the same whatever the order values were added in", () => {
    const a = { ...EVERYTHING, labels: ["a", "b"] };
    expect(sameFilters(a, { ...EVERYTHING, labels: toggle(["b"], "a") })).toBe(true);
    expect(sameFilters(a, { ...EVERYTHING, labels: toggle(["a", "b"], "a") })).toBe(false);
  });
});
