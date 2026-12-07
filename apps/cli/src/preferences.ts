// Inbox filters and saved views of one person.

import type { InboxFilters, InboxPreferences, SavedView } from "@sift/api-types";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./db/open.ts";
import { prefs, savedViews } from "./db/schema.ts";

/** Key in `prefs`: the filters to restore next time. */
const FILTERS = "inbox-filters";

const REVIEW_FILTERS = [
  "needs-your-review",
  "reviewed-by-you",
  "none",
  "approved",
  "changes-requested",
] as const;

const names = z.array(z.string().min(1).max(200)).max(500);

export const inboxFiltersSchema = z.strictObject({
  search: z.string().max(500),
  hiddenRepos: names,
  authors: names,
  excludedAuthors: names,
  labels: names,
  reviews: z.array(z.enum(REVIEW_FILTERS)).max(REVIEW_FILTERS.length),
  assignees: names,
  hideDrafts: z.boolean(),
  sort: z.enum(["updated-desc", "updated-asc", "risk-desc"]),
  group: z.enum(["none", "involvement", "repo"]),
}) satisfies z.ZodType<InboxFilters>;

export const savedViewInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  filters: inboxFiltersSchema,
});

/** Stored filters, or null when a different version of Sift wrote something else. */
function readFilters(value: unknown): InboxFilters | null {
  const parsed = inboxFiltersSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function readPreferences(db: Db, userLogin: string): InboxPreferences {
  const stored = db
    .select()
    .from(prefs)
    .where(and(eq(prefs.userLogin, userLogin), eq(prefs.key, FILTERS)))
    .get();
  const views = db
    .select()
    .from(savedViews)
    .where(eq(savedViews.userLogin, userLogin))
    .orderBy(asc(savedViews.position), asc(savedViews.id))
    .all()
    .flatMap((row): SavedView[] => {
      const filters = readFilters(row.filters);
      return filters ? [{ id: row.id, name: row.name, filters }] : [];
    });
  return { filters: readFilters(stored?.value), views };
}

export function saveFilters(db: Db, userLogin: string, filters: InboxFilters): void {
  db.insert(prefs)
    .values({ userLogin, key: FILTERS, value: filters })
    .onConflictDoUpdate({ target: [prefs.userLogin, prefs.key], set: { value: filters } })
    .run();
}

/** Save a view; one with the same name is replaced. */
export function saveView(
  db: Db,
  userLogin: string,
  name: string,
  filters: InboxFilters,
): SavedView {
  const value = { ...filters };
  const row = db
    .insert(savedViews)
    .values({ userLogin, name, filters: value })
    .onConflictDoUpdate({
      target: [savedViews.userLogin, savedViews.name],
      set: { filters: value },
    })
    .returning()
    .get();
  return { id: row.id, name: row.name, filters };
}

export function deleteView(db: Db, userLogin: string, id: number): void {
  db.delete(savedViews)
    .where(and(eq(savedViews.userLogin, userLogin), eq(savedViews.id, id)))
    .run();
}

/** Key in `prefs`: whether a person of a shared Sift wants automatic triage. */
const AUTO_TRIAGE = "triage-auto";

/** A person's own choice about automatic triage; null when they made none. */
export function personalAutoTriage(db: Db, userLogin: string): boolean | null {
  const row = db
    .select()
    .from(prefs)
    .where(and(eq(prefs.userLogin, userLogin), eq(prefs.key, AUTO_TRIAGE)))
    .get();
  return typeof row?.value === "boolean" ? row.value : null;
}

export function savePersonalAutoTriage(db: Db, userLogin: string, on: boolean): void {
  db.insert(prefs)
    .values({ userLogin, key: AUTO_TRIAGE, value: on })
    .onConflictDoUpdate({ target: [prefs.userLogin, prefs.key], set: { value: on } })
    .run();
}
