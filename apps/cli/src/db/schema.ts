// The SQLite schema: the tables of docs/architecture.md, section 9.
//
// Conventions:
// - Timestamps are integers, milliseconds since the Unix epoch.
// - Columns that hold structured data are JSON text; `$type` names the shape.
// - Rows that belong to a person carry their GitHub login (`user_login`).
//
// After changing this file run `pnpm --filter @sift/cli db:generate` and
// commit the new migration in apps/cli/drizzle.

import type {
  AgentEffort,
  AgentProviderName,
  CheckSummary,
  DecisionAnswer,
  DecisionRole,
  LabelRef,
  MergeableState,
  PullRequestState,
  ReviewSummary,
  RiskTier,
  TriageFailureKind,
  TriageRunStatus,
  TriageTrigger,
  UserRef,
} from "@sift/api-types";
import { sql } from "drizzle-orm";
import type { KeptLine } from "../comment-lines.ts";
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const timestamp = (name: string) => integer(name, { mode: "timestamp_ms" });
const createdAt = () =>
  timestamp("created_at")
    .notNull()
    .$defaultFn(() => new Date());
const updatedAt = () =>
  timestamp("updated_at")
    .notNull()
    .$defaultFn(() => new Date())
    .$onUpdateFn(() => new Date());

/** Repositories Sift has seen, with settings and the path of the managed clone. */
export const repos = sqliteTable(
  "repos",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    /** GitHub's id, which survives renames. */
    nodeId: text("node_id"),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    /** Per-repository override of automatic triage; null follows the global setting. */
    autoTriage: integer("auto_triage", { mode: "boolean" }),
    /** Path of Sift's own clone under the data directory; null until the first triage. */
    clonePath: text("clone_path"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("repos_owner_name").on(table.owner, table.name),
    uniqueIndex("repos_node_id").on(table.nodeId),
  ],
);

/** Repositories a person added; all their open pull requests show in that person's inbox. */
export const trackedRepos = sqliteTable(
  "tracked_repos",
  {
    userLogin: text("user_login").notNull(),
    repoId: integer("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.userLogin, table.repoId] })],
);

/**
 * People signed in to a shared Sift, one row per sign-in. Unused by one
 * person's Sift, which stores no token. The tokens are encrypted with the
 * deployment's key; the id is the SHA-256 of the cookie, never the cookie.
 */
export const sessions = sqliteTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    userLogin: text("user_login").notNull(),
    avatarUrl: text("avatar_url"),
    /** The user token, encrypted. Any length: GitHub's tokens are not always 40 characters. */
    accessToken: text("access_token").notNull(),
    /** Null when the App's tokens do not expire. */
    accessExpiresAt: timestamp("access_expires_at"),
    /** The token that renews it, encrypted; null when the App's tokens do not expire. */
    refreshToken: text("refresh_token"),
    refreshExpiresAt: timestamp("refresh_expires_at"),
    createdAt: createdAt(),
    lastUsedAt: timestamp("last_used_at")
      .notNull()
      .$defaultFn(() => new Date()),
  },
  (table) => [index("sessions_user").on(table.userLogin)],
);

/** Snapshot of each pull request, for the inbox. */
export const pullRequests = sqliteTable(
  "pull_requests",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    repoId: integer("repo_id")
      .notNull()
      .references(() => repos.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    /** GitHub's id, to ask for many pull requests at once. */
    nodeId: text("node_id"),
    title: text("title").notNull(),
    url: text("url").notNull(),
    author: text("author", { mode: "json" }).$type<UserRef>().notNull(),
    state: text("state").$type<PullRequestState>().notNull(),
    isDraft: integer("is_draft", { mode: "boolean" }).notNull().default(false),
    headRef: text("head_ref").notNull(),
    headSha: text("head_sha").notNull(),
    baseRef: text("base_ref").notNull(),
    labels: text("labels", { mode: "json" }).$type<LabelRef[]>().notNull(),
    assignees: text("assignees", { mode: "json" }).$type<UserRef[]>().notNull(),
    checkSummary: text("check_summary", { mode: "json" }).$type<CheckSummary>().notNull(),
    /** Approvals, requested changes and requested reviewers. */
    reviewSummary: text("review_summary", { mode: "json" }).$type<ReviewSummary>().notNull(),
    unresolvedThreads: integer("unresolved_threads").notNull().default(0),
    mergeable: text("mergeable").$type<MergeableState>().notNull().default("unknown"),
    /** GitHub's updated time of the pull request. */
    githubUpdatedAt: timestamp("github_updated_at").notNull(),
    /** When Sift last refreshed this row from GitHub. */
    syncedAt: timestamp("synced_at").notNull(),
  },
  (table) => [
    uniqueIndex("pull_requests_repo_number").on(table.repoId, table.number),
    index("pull_requests_state").on(table.state),
  ],
);

/** Which pull requests are in a person's inbox, and why, as of the last sync. */
export const inboxEntries = sqliteTable(
  "inbox_entries",
  {
    userLogin: text("user_login").notNull(),
    pullRequestId: integer("pull_request_id")
      .notNull()
      .references(() => pullRequests.id, { onDelete: "cascade" }),
    authored: integer("authored", { mode: "boolean" }).notNull(),
    /** Their review is requested, directly or through a team. */
    reviewRequested: integer("review_requested", { mode: "boolean" }).notNull(),
    assigned: integer("assigned", { mode: "boolean" }).notNull(),
    /** They submitted a review of somebody else's pull request. */
    reviewed: integer("reviewed", { mode: "boolean" }).notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.userLogin, table.pullRequestId] })],
);

/** The stored diff per pull request head commit. A triage is only meaningful against the diff it was validated with. */
export const diffs = sqliteTable(
  "diffs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    pullRequestId: integer("pull_request_id")
      .notNull()
      .references(() => pullRequests.id, { onDelete: "cascade" }),
    headSha: text("head_sha").notNull(),
    baseSha: text("base_sha"),
    /** The unified diff text. */
    content: text("content").notNull(),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("diffs_pr_head").on(table.pullRequestId, table.headSha)],
);

/** One row per triage attempt. */
export const triageRuns = sqliteTable(
  "triage_runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    pullRequestId: integer("pull_request_id")
      .notNull()
      .references(() => pullRequests.id, { onDelete: "cascade" }),
    headSha: text("head_sha").notNull(),
    status: text("status").$type<TriageRunStatus>().notNull().default("queued"),
    /** GitHub login of the person who caused the run. */
    requestedBy: text("requested_by").notNull(),
    /** What started it. The person's own requests run before automatic ones. */
    trigger: text("trigger").$type<TriageTrigger>().notNull().default("asked"),
    provider: text("provider").$type<AgentProviderName>().notNull(),
    model: text("model"),
    /** The effort the model was given; null when the provider left the model's own default. */
    effort: text("effort").$type<AgentEffort>(),
    skillVersion: text("skill_version"),
    /** How many times the validator sent the output back to the agent. */
    repairRounds: integer("repair_rounds").notNull().default(0),
    /** Whatever the agent tool reports about tokens and cost. */
    usage: text("usage", { mode: "json" }).$type<Record<string, unknown>>(),
    error: text("error"),
    /** What kind of failure `error` describes; null unless the run failed. */
    failureKind: text("failure_kind").$type<TriageFailureKind>(),
    /** Things a person may want to know about a run that did not fail it, such as a file count that differs from GitHub's. */
    notes: text("notes", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'`),
    /** Milliseconds spent in each phase: prepare, agent, check, store. */
    timings: text("timings", { mode: "json" }).$type<Record<string, number>>(),
    queuedAt: timestamp("queued_at")
      .notNull()
      .$defaultFn(() => new Date()),
    startedAt: timestamp("started_at"),
    finishedAt: timestamp("finished_at"),
  },
  (table) => [
    index("triage_runs_pr_head").on(table.pullRequestId, table.headSha),
    index("triage_runs_status").on(table.status),
  ],
);

/** The accepted triage JSON per pull request head commit, with the fields the inbox needs copied out. */
export const triages = sqliteTable(
  "triages",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    pullRequestId: integer("pull_request_id")
      .notNull()
      .references(() => pullRequests.id, { onDelete: "cascade" }),
    headSha: text("head_sha").notNull(),
    /** The run that produced it; null when another producer submitted the triage. */
    runId: integer("run_id").references(() => triageRuns.id, { onDelete: "set null" }),
    /** The diff it was validated against. */
    diffId: integer("diff_id")
      .notNull()
      .references(() => diffs.id),
    schemaVersion: integer("schema_version").notNull(),
    /** The whole sift-triage.json, as validated. */
    content: text("content").notNull(),
    tier: text("tier").$type<RiskTier>().notNull(),
    headline: text("headline").notNull(),
    filesMustRead: integer("files_must_read").notNull(),
    filesWorthALook: integer("files_worth_a_look").notNull(),
    filesSkimOrSkip: integer("files_skim_or_skip").notNull(),
    decisionCount: integer("decision_count").notNull(),
    hasWalkthrough: integer("has_walkthrough", { mode: "boolean" }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("triages_pr_head").on(table.pullRequestId, table.headSha)],
);

/** A person's answer to one decision, in one role, for the triage of one head commit. */
export const decisionResponses = sqliteTable(
  "decision_responses",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    pullRequestId: integer("pull_request_id")
      .notNull()
      .references(() => pullRequests.id, { onDelete: "cascade" }),
    /** The head commit the answer was given at. */
    headSha: text("head_sha").notNull(),
    /**
     * The triage the answer was given for. Decision ids are only unique within
     * one triage, and a head can be triaged again. Not a foreign key: a new
     * triage replaces the row of the old one, and its answers are kept.
     */
    triageId: integer("triage_id"),
    decisionId: text("decision_id").notNull(),
    role: text("role").$type<DecisionRole>().notNull(),
    answer: text("answer").$type<DecisionAnswer>().notNull(),
    /** The GitHub review thread that "discuss" opened. */
    githubThreadId: text("github_thread_id"),
    userLogin: text("user_login").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("decision_responses_unique").on(
      table.pullRequestId,
      table.triageId,
      table.decisionId,
      table.role,
      table.userLogin,
    ),
  ],
);

/** Per person and pull request: the last reviewed commit and the walkthrough steps marked as viewed. */
export const reviewMarks = sqliteTable(
  "review_marks",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    pullRequestId: integer("pull_request_id")
      .notNull()
      .references(() => pullRequests.id, { onDelete: "cascade" }),
    userLogin: text("user_login").notNull(),
    lastReviewedSha: text("last_reviewed_sha"),
    /** The triage whose steps `viewedSteps` names. Not a foreign key, as with answers. */
    viewedStepsTriageId: integer("viewed_steps_triage_id"),
    viewedSteps: text("viewed_steps", { mode: "json" })
      .$type<string[]>()
      .notNull()
      .$defaultFn(() => []),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("review_marks_pr_user").on(table.pullRequestId, table.userLogin)],
);

/** Review comments written in Sift and not yet submitted to GitHub. */
export const draftComments = sqliteTable(
  "draft_comments",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    pullRequestId: integer("pull_request_id")
      .notNull()
      .references(() => pullRequests.id, { onDelete: "cascade" }),
    userLogin: text("user_login").notNull(),
    /** The commit the line numbers refer to. */
    headSha: text("head_sha").notNull(),
    path: text("path").notNull(),
    side: text("side").$type<"LEFT" | "RIGHT">().notNull(),
    line: integer("line").notNull(),
    startLine: integer("start_line"),
    body: text("body").notNull(),
    /** Set when the draft is a reply in an existing GitHub thread. */
    inReplyToThreadId: text("in_reply_to_thread_id"),
    /**
     * The diff lines it is on, as they were when it was written. When the
     * pull request moves on, it is sent only if they are the same then.
     */
    lines: text("lines", { mode: "json" })
      .$type<KeptLine[]>()
      .notNull()
      .default(sql`'[]'`),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("draft_comments_pr_user").on(table.pullRequestId, table.userLogin)],
);

/** Named inbox filters. */
export const savedViews = sqliteTable(
  "saved_views",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    userLogin: text("user_login").notNull(),
    name: text("name").notNull(),
    filters: text("filters", { mode: "json" }).$type<Record<string, unknown>>().notNull(),
    position: integer("position").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [uniqueIndex("saved_views_user_name").on(table.userLogin, table.name)],
);

/** Per-person settings of the web app, such as the filters to restore next time. Keys are listed in src/preferences.ts and src/inbox.ts. */
export const prefs = sqliteTable(
  "prefs",
  {
    userLogin: text("user_login").notNull(),
    key: text("key").notNull(),
    value: text("value", { mode: "json" }).$type<unknown>().notNull(),
    updatedAt: updatedAt(),
  },
  (table) => [primaryKey({ columns: [table.userLogin, table.key] })],
);
