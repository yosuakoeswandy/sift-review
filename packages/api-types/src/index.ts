// The contract between the web app and the local server.
// Types only. Everything here is plain JSON: timestamps are ISO 8601 strings,
// absent values are null, and nothing is a class.
//
// Derived from docs/architecture.md, sections 7, 9 and 11, and the pages of
// docs/features/.

import type { DiffFile } from "@sift/diff";
import type { Triage, RiskTier } from "@sift/schema";

export type { DiffFile, DiffHunk, DiffLine, DiffLineKind, DiffSide } from "@sift/diff";
export type { Attention, Decision, RiskTier, Triage, Walkthrough } from "@sift/schema";

/** An ISO 8601 timestamp in UTC, for example "2026-11-24T15:52:00Z". */
export type IsoDateTime = string;

// ---------------------------------------------------------------------------
// Shared pieces

export interface RepoRef {
  owner: string;
  name: string;
}

export interface UserRef {
  login: string;
  avatarUrl: string | null;
}

export interface LabelRef {
  name: string;
  /** Six hex digits without "#", as GitHub gives it. */
  color: string;
}

export type PullRequestState = "open" | "closed" | "merged";

/** "unknown" while GitHub is still computing it. */
export type MergeableState = "mergeable" | "conflicting" | "unknown";

export type CheckStatus = "passed" | "failed" | "pending" | "skipped" | "neutral";

export interface CheckItem {
  name: string;
  status: CheckStatus;
  /** Link to the check's page; always http or https. */
  url: string | null;
  /** How long it ran; null while it runs or when GitHub does not say. */
  durationSeconds: number | null;
}

/**
 * The inbox shows `passed` out of `total`; the popover lists `items`.
 * Skipped and neutral checks are in `items` but not in `total`: they neither
 * pass nor block.
 */
export interface CheckSummary {
  total: number;
  passed: number;
  failed: number;
  pending: number;
  items: CheckItem[];
}

export interface ReviewSummary {
  approvedBy: UserRef[];
  changesRequestedBy: UserRef[];
  requestedReviewers: UserRef[];
}

// ---------------------------------------------------------------------------
// Triage runs

/** An agent tool (`claude`, `copilot`), or the model's API called by Sift itself (`claude-api`). */
export type AgentProviderName = "claude" | "copilot" | "claude-api" | "copilot-sdk";

/** How hard the agent's model thinks before it answers. */
export type AgentEffort = "low" | "medium" | "high";

/**
 * queued -> running -> succeeded | failed. A run for a newer head commit
 * supersedes queued and running runs for older ones.
 */
export type TriageRunStatus = "queued" | "running" | "succeeded" | "failed" | "superseded";

/**
 * What started a run. The person's own ("asked", "opened") run before
 * automatic ones.
 * - asked: the person pressed a button, or ran `sift triage`.
 * - opened: the person opened the page of a pull request with no triage of its head.
 * - automatic: an inbox refresh found a pull request that requests their review (`triage.auto`).
 */
export type TriageTrigger = "asked" | "opened" | "automatic";

/** Why a run failed. The run's `error` says it in words. */
export type TriageFailureKind =
  | "not-installed"
  | "too-old"
  | "not-signed-in"
  /** The deployment's API key was refused or is out of credit. */
  | "api-key"
  | "usage-limit"
  | "unknown-model"
  | "time-limit"
  | "stopped"
  | "agent-error"
  | "invalid-output"
  | "git"
  | "github"
  /** The person cancelled it. */
  | "cancelled"
  /** Sift stopped while it ran. */
  | "interrupted";

/** Where an active run is. "waiting" is queued behind others. */
export type TriagePhase =
  "waiting" | "preparing" | "analysing" | "checking" | "repairing" | "storing";

export interface TriageProgress {
  phase: TriagePhase;
  /** While waiting: how many runs are before this one, the running one included. */
  ahead: number | null;
  /** While repairing: which repair, from 1. */
  round: number | null;
  /** When the current phase began. */
  phaseSince: IsoDateTime;
}

export interface TriageRun {
  id: number;
  headSha: string;
  status: TriageRunStatus;
  trigger: TriageTrigger;
  provider: AgentProviderName;
  model: string | null;
  /** The effort the model was given; null when the provider left the model's own default. */
  effort: AgentEffort | null;
  /** How many times the validator sent the output back to the agent. */
  repairRounds: number;
  queuedAt: IsoDateTime;
  startedAt: IsoDateTime | null;
  finishedAt: IsoDateTime | null;
  /** Set while the run is queued or running. */
  progress: TriageProgress | null;
  /** Why the run failed, in words a person can act on; null otherwise. */
  error: string | null;
  failureKind: TriageFailureKind | null;
  /** Things that did not fail the run, such as a file count that differs from GitHub's. */
  notes: string[];
  /** The agent tool's cost estimate at list prices; not a charge on a subscription. */
  costUsd: number | null;
}

/** The fields of an accepted triage that the inbox needs, copied out of its JSON. */
export interface TriageSummary {
  /** The commit the triage describes. */
  headSha: string;
  tier: RiskTier;
  /** Agent-written. Render as plain text. */
  headline: string;
  files: { mustRead: number; worthALook: number; skimOrSkip: number };
  decisions: number;
  hasWalkthrough: boolean;
  createdAt: IsoDateTime;
}

/**
 * Where a pull request stands with triage. What to show:
 *
 * - `summary` null, `activeRun` null: never triaged; show no tier.
 * - `summary` null, `activeRun` set: "Analyzing".
 * - `summary` set, `activeRun` set: the last tier, marked provisional.
 * - `summary` set, `stale` true: the tier, marked as behind the pull request's head.
 * - `lastRun` failed and no newer triage: the run's error.
 */
export interface TriageState {
  /** The triage of the current head if there is one, otherwise the newest for an older head. */
  summary: TriageSummary | null;
  /** True when `summary` describes an older commit than the pull request's head. */
  stale: boolean;
  /** The queued or running run for the current head, if any. */
  activeRun: TriageRun | null;
  /** The most recent finished run for the current head, if any. */
  lastRun: TriageRun | null;
}

// ---------------------------------------------------------------------------
// Inbox

export interface InboxRow {
  repo: RepoRef;
  number: number;
  title: string;
  /** The pull request on GitHub. */
  url: string;
  state: PullRequestState;
  isDraft: boolean;
  author: UserRef;
  labels: LabelRef[];
  headRef: string;
  headSha: string;
  baseRef: string;
  updatedAt: IsoDateTime;
  checks: CheckSummary;
  reviews: ReviewSummary;
  assignees: UserRef[];
  /** Unresolved review threads. */
  unresolvedThreads: number;
  mergeable: MergeableState;
  /** How the pull request involves the person running Sift; drives grouping. */
  involvement: {
    authored: boolean;
    /** Their review is requested, directly or through a team. */
    reviewRequested: boolean;
    assigned: boolean;
    /** They submitted a review of somebody else's pull request. */
    reviewed: boolean;
  };
  triage: TriageState;
  /**
   * Decisions of the shown triage and how many the person has answered.
   * Counts this person's own answers only. For the author, a decision whose
   * source is "description" counts as answered. Null when there is no triage.
   */
  decisions: { total: number; answered: number } | null;
}

export interface InboxRepo extends RepoRef {
  /** True when the person added the repository in settings, false when it is only seen through a pull request. */
  tracked: boolean;
  /** Rows of this repository in the inbox. */
  openPullRequests: number;
  /** Why the last sync could not read this tracked repository; null when it could. */
  error: string | null;
}

export interface InboxResponse {
  /** The GitHub user whose token Sift uses. */
  viewer: UserRef;
  rows: InboxRow[];
  repos: InboxRepo[];
  /** When the snapshot was last refreshed from GitHub; null before the first sync. */
  syncedAt: IsoDateTime | null;
  /** True while a refresh is running. */
  syncing: boolean;
  /** Why the last refresh failed; null when it succeeded. The rows are then the last good snapshot. */
  syncError: ApiError | null;
}

export type ReviewFilter =
  "needs-your-review" | "reviewed-by-you" | "none" | "approved" | "changes-requested";
export type InboxSort = "updated-desc" | "updated-asc" | "risk-desc";
/** "involvement" groups by what the person has to do with each pull request. */
export type InboxGroup = "none" | "involvement" | "repo";

/** What the inbox is filtered, sorted and grouped by. An empty list filters nothing. */
export interface InboxFilters {
  search: string;
  /** Repositories whose checkbox is off, as "owner/name". A new repository shows by default. */
  hiddenRepos: string[];
  authors: string[];
  excludedAuthors: string[];
  labels: string[];
  reviews: ReviewFilter[];
  /** Logins. */
  assignees: string[];
  hideDrafts: boolean;
  sort: InboxSort;
  group: InboxGroup;
}

/** A named set of inbox filters. */
export interface SavedView {
  id: number;
  name: string;
  filters: InboxFilters;
}

/** POST /api/views */
export interface SavedViewInput {
  name: string;
  filters: InboxFilters;
}

/** GET /api/inbox/preferences: the filters of the last session and the saved views. */
export interface InboxPreferences {
  /** Null when the person has never changed them. */
  filters: InboxFilters | null;
  views: SavedView[];
}

// ---------------------------------------------------------------------------
// Decision responses

export type DecisionRole = "author" | "reviewer";

/**
 * - author: "confirmed-intended". A decision whose `source` is "description"
 *   needs no stored answer; the UI shows it as "Stated in the description".
 * - reviewer: "agree" or "discuss". "discuss" opens a review thread on GitHub
 *   at the decision's primary anchor.
 */
export type DecisionAnswer = "confirmed-intended" | "agree" | "discuss";

export interface DecisionResponse {
  /** The decision's id within its triage, for example "d1". */
  decisionId: string;
  role: DecisionRole;
  answer: DecisionAnswer;
  /**
   * The head commit of the triage the answer was given for. Decision ids are
   * only unique within one triage, so an answer belongs to that commit.
   */
  headSha: string;
  /** The GitHub review thread opened by "discuss"; null otherwise. */
  githubThreadId: string | null;
  /** Who answered: the GitHub login of the person running Sift. */
  userLogin: string;
  answeredAt: IsoDateTime;
}

/**
 * Body of PUT /api/repos/:owner/:name/pulls/:number/triage/:triageId/decisions/:decisionId,
 * which sets or withdraws one response. The author confirms decisions whose
 * source is "code"; anyone else agrees. The server refuses any other answer.
 */
export interface DecisionResponseInput {
  role: DecisionRole;
  /** Null withdraws the answer. */
  answer: DecisionAnswer | null;
}

/** The answer to a change of a response: this person's responses for that triage, as stored. */
export interface DecisionResponsesResponse {
  responses: DecisionResponse[];
}

/** Body of PUT /api/repos/:owner/:name/pulls/:number/triage/:triageId/steps/:stepId. */
export interface ViewedStepInput {
  viewed: boolean;
}

/** The answer to marking a step: the ids of the steps of that triage this person marked as viewed. */
export interface ViewedStepsResponse {
  viewedSteps: string[];
}

/**
 * Body of PUT /api/repos/:owner/:name/pulls/:number/files/viewed, which ticks
 * a file as viewed on GitHub, or unticks it. Answers with the `PrDetail` read
 * again from GitHub.
 */
export interface ViewedFileInput {
  path: string;
  viewed: boolean;
}

/**
 * Answer of GET /api/repos/:owner/:name/commits/:sha/file?path=…: a file as it
 * is at a commit, for the lines that a diff leaves out between its hunks.
 */
export interface FileLinesResponse {
  /** Every line of the file, without its line ending; line 1 is first. */
  lines: string[];
}

// ---------------------------------------------------------------------------
// Pull request detail

export interface PrCommit {
  sha: string;
  /** First line of the commit message. */
  messageHeadline: string;
  author: UserRef | null;
  authoredAt: IsoDateTime;
}

export interface PrComment {
  /** GitHub's node id. */
  id: string;
  /** Set on the text a person submitted with a review; null for an ordinary comment. */
  review: "approved" | "changes-requested" | "commented" | "dismissed" | null;
  author: UserRef | null;
  /** Markdown as written on GitHub. */
  body: string;
  createdAt: IsoDateTime;
  url: string;
}

/** A review thread on a line or a range of lines. */
export interface ReviewThread {
  /** GitHub's node id. */
  id: string;
  path: string;
  side: "LEFT" | "RIGHT";
  /** Last line of the range; null when the thread is outdated and GitHub no longer places it. */
  line: number | null;
  /** First line when the thread covers several lines; otherwise null. */
  startLine: number | null;
  isResolved: boolean;
  isOutdated: boolean;
  comments: PrComment[];
}

/**
 * Lines of one side of a file, as GitHub places a review comment: `side` and
 * the line numbers follow the triage's anchors. A RIGHT range includes the
 * removed lines between its lines. `startLine` is null for one line.
 */
export interface LinePlace {
  path: string;
  side: "LEFT" | "RIGHT";
  line: number;
  startLine: number | null;
}

/** A review comment written in Sift and not yet submitted to GitHub. */
export interface DraftComment extends LinePlace {
  id: number;
  body: string;
  /** The commit the line numbers refer to. */
  headSha: string;
  /** Set when the draft is a reply in an existing thread. Sift does not write these. */
  inReplyToThreadId: string | null;
  /**
   * True when the pull request moved on since the draft was written and its
   * lines are not the same in the current diff. It is not sent until it is
   * moved to a line of the current diff or discarded.
   */
  outdated: boolean;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

/** Body of POST /api/repos/:owner/:name/pulls/:number/drafts, which adds a comment to the review. */
export interface DraftCommentInput extends LinePlace {
  /** Markdown. */
  body: string;
  /** The head commit of the diff the person wrote it on. Refused when it is not the current one. */
  headSha: string;
}

/**
 * Body of PATCH /api/repos/:owner/:name/pulls/:number/drafts/:id: new text,
 * and a new place when the draft is moved.
 */
export interface DraftCommentEdit {
  body: string;
  place: (LinePlace & { headSha: string }) | null;
}

/** The answer to a change of a draft: this person's drafts on the pull request, as stored. */
export interface DraftsResponse {
  drafts: DraftComment[];
}

/**
 * Body of POST /api/repos/:owner/:name/pulls/:number/threads, a comment sent
 * to GitHub at once. With `line` null it is on the file as a whole.
 */
export interface ThreadInput {
  path: string;
  side: "LEFT" | "RIGHT";
  line: number | null;
  startLine: number | null;
  body: string;
  headSha: string;
  /** A draft of the person's that this comment replaces, discarded once GitHub has it. */
  replacesDraft?: number | null;
}

/**
 * Body of POST …/threads/:threadId/replies (a reply sent at once), of
 * POST …/comments (a comment on the pull request as a whole), and of
 * POST …/triage/:triageId/decisions/:decisionId/discuss (a thread on the
 * decision's primary anchor, which also stores a "discuss" answer).
 */
export interface CommentInput {
  body: string;
}

/** Body of PUT …/threads/:threadId/resolved. */
export interface ResolveInput {
  resolved: boolean;
}

/** What a review says about the pull request as a whole. */
export type ReviewEvent = "comment" | "approve" | "request-changes";

/**
 * Body of POST /api/repos/:owner/:name/pulls/:number/reviews, which submits
 * the review with every draft. Answers with the `PrDetail` read again.
 */
export interface ReviewInput {
  event: ReviewEvent;
  /** Markdown; may be empty when there are drafts or the event is not "comment". */
  body: string;
  /** The head commit of the page the person reviewed. Refused when the pull request moved on since. */
  headSha: string;
}

/**
 * A diff as sent to the web app: the parsed model of @sift/diff. Resolve
 * anchors, focus ranges and slices against it with `resolveRange`.
 */
export interface PrDiff {
  /** The head commit this diff was taken at. */
  headSha: string;
  files: DiffFile[];
  /** Null when the diff is complete. GitHub limits how much of a large pull request it sends. */
  partial: {
    /** Changed files that are listed in `files` without their lines. */
    omittedPaths: string[];
    /** Changed files that are not in `files` at all. */
    missingFiles: number;
  } | null;
}

/** An accepted triage with everything needed to draw it. */
export interface PrTriage {
  /**
   * Identifies this triage among all triages of the pull request, including
   * a later one of the same head commit. Answers and viewed steps belong to it.
   */
  id: number;
  /** Agent-written strings inside are plain text; never render them as HTML or Markdown. */
  triage: Triage;
  /**
   * The diff the triage was validated against. Line numbers in `triage` are
   * only meaningful against this diff, so the UI renders this one.
   */
  diff: PrDiff;
  /** This person's answers for this triage's decisions. */
  responses: DecisionResponse[];
  /** Ids of the walkthrough steps this person marked as viewed. */
  viewedSteps: string[];
  createdAt: IsoDateTime;
  provider: AgentProviderName | null;
  model: string | null;
  /** The effort the model was given; null when unknown or left to the model. */
  effort: AgentEffort | null;
}

export interface PrDetail {
  repo: RepoRef;
  number: number;
  title: string;
  url: string;
  state: PullRequestState;
  isDraft: boolean;
  author: UserRef;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
  /** The description, Markdown as written on GitHub. */
  body: string;
  head: { ref: string; sha: string };
  base: { ref: string; sha: string | null };
  labels: LabelRef[];
  assignees: UserRef[];
  additions: number;
  deletions: number;
  changedFiles: number;
  commits: PrCommit[];
  checks: CheckSummary;
  reviews: ReviewSummary;
  mergeable: MergeableState;
  /** Comments on the pull request as a whole and the texts of submitted reviews, oldest first. */
  comments: PrComment[];
  threads: ReviewThread[];
  drafts: DraftComment[];
  /**
   * Paths the person ticked as viewed on GitHub, as GitHub says now. GitHub
   * clears a mark when the file changes in a later push.
   */
  viewedFiles: string[];
  /**
   * The person's unsubmitted review on GitHub, started there. GitHub allows
   * one per person, so Sift cannot submit a review while it exists.
   */
  pendingReview: { url: string } | null;
  /** The last commit the person reviewed in Sift; null if none. */
  lastReviewedSha: string | null;
  triageState: TriageState;
  /** The triage that `triageState.summary` describes; null when the pull request was never triaged. */
  triage: PrTriage | null;
  /**
   * The live diff at `head.sha`, for when there is no triage or the triage
   * is stale. Null when `triage.diff` is already the diff of the current head.
   */
  liveDiff: PrDiff | null;
  /** Why `liveDiff` is needed but missing; null otherwise. */
  liveDiffError: string | null;
  /**
   * Parts GitHub withheld because the token may not read them, such as
   * "commits" (and with them the checks). Empty when nothing was withheld.
   */
  withheld: string[];
  /** When the GitHub part of this response was read. */
  fetchedAt: IsoDateTime;
}

// ---------------------------------------------------------------------------
// Triage queue and settings

/** An active run with the pull request it is for. */
export interface QueuedRun {
  /** Null, with `number` and `title`, for a run of a repository the person cannot read: "another run". */
  repo: RepoRef | null;
  number: number | null;
  title: string | null;
  run: TriageRun;
}

/** GET /api/triage/queue: the running run first, then the waiting ones in the order they will run. */
export interface TriageQueueResponse {
  runs: QueuedRun[];
}

/** Whether the agent tool can run: installed, recent enough, signed in. */
export interface ProviderCheck {
  ok: boolean;
  /** The tool's version, when it could be read. */
  version: string | null;
  /** How the tool is signed in, when it says. */
  account: string | null;
  /** What is wrong and what to do; null when `ok`. */
  message: string | null;
  /** The tool's own message, when it printed one. */
  toolMessage: string | null;
  checkedAt: IsoDateTime;
}

/** Where Sift read its settings: a file the person edits, or its environment. */
export type SettingsSource = "file" | "environment";

/** GET /api/settings: Sift's triage settings, read only. */
export interface SettingsResponse {
  source: SettingsSource;
  /** Absolute path of config.json, where these are changed; null when they come from the environment. */
  configFile: string | null;
  /** The name of each setting where it is changed: a key of config.json or an environment variable. */
  names: {
    provider: string;
    model: string;
    effort: string;
    autoTriage: string;
    timeoutMinutes: string;
  };
  /** What pays for the model: the person's login to the tool, the deployment's API key, or an organization's Copilot through Sift's GitHub App. */
  credential: "login" | "api-key" | "organization";
  provider: AgentProviderName;
  /** The tool's name as people know it. */
  providerLabel: string;
  /** False until someone has run the provider against the real tool. */
  providerTested: boolean;
  /** The model each run uses. */
  model: string;
  /** True when config.json names no model, so Sift uses the provider's default. */
  modelIsDefault: boolean;
  /** How hard the model thinks, for a provider and model that take an effort level. */
  effort: AgentEffort;
  /** Triage every pull request that requests the person's review. */
  autoTriage: boolean;
  timeoutMinutes: number;
  /** Null when Sift starts no runs at all; `triageDisabled` says why. */
  check: ProviderCheck | null;
  /** Why Sift starts no runs, such as sample data; null when it does. */
  triageDisabled: string | null;
  /**
   * The signed-in person's own settings, which they change on the page. Null
   * when Sift runs for one person, whose settings are all in `source`.
   */
  personal: PersonalSettings | null;
  /**
   * Whether a run's agent is a command-line tool with tools of its own. False
   * when the model can only call Sift's functions.
   */
  agentTool: boolean;
  /**
   * What the deployment's runs cost and who caused them. Null when Sift runs
   * for one person, on their own subscription.
   */
  spending: Spending | null;
}

/** Runs and what the agent tool reported they cost, over a day or a month (UTC). */
export interface SpendingTotals {
  /** Runs that count: waiting, running, or whose agent ran. */
  runs: number;
  /** The sum of the costs the agent tool reported, at list prices. */
  costUsd: number;
  /** Of `runs`, those that ended without a reported cost, such as one stopped mid-round. */
  runsWithoutCost: number;
}

/** The runs one person caused. No repository, pull request or title. */
export interface PersonSpending {
  login: string;
  runsToday: number;
  runsThisMonth: number;
  /** Of `runsThisMonth`, those started by automatic triage for this person. */
  automaticThisMonth: number;
  costUsdThisMonth: number;
}

export interface Spending {
  today: SpendingTotals;
  month: SpendingTotals;
  /** Everybody who caused a run this month, most runs first. */
  people: PersonSpending[];
  /** The deployment's limits for a day; null for none. */
  limits: {
    runsPerDay: number | null;
    runsPerPersonPerDay: number | null;
    usdPerDay: number | null;
  };
  /** The variable each limit is changed by. */
  limitNames: { runsPerDay: string; runsPerPersonPerDay: string; usdPerDay: string };
  /** Automatic runs stop at this share of each limit, from 0 to 1. */
  automaticShare: number;
  /** When today's counts start again: the next midnight in UTC. */
  dayEnds: IsoDateTime;
}

/** What one person sets for themselves on a shared Sift. */
export interface PersonalSettings {
  /**
   * Triage the pull requests that request this person's review. Only offered
   * when the deployment turns automatic triage on; null when it is off.
   */
  autoTriage: boolean | null;
}

/** PUT /api/settings/personal */
export interface PersonalSettingsInput {
  autoTriage: boolean;
}

// ---------------------------------------------------------------------------
// Service

/** GET /api/health */
export interface HealthResponse {
  status: "ok" | "error";
  /** The version of the sift command. */
  version: string;
  database: {
    status: "ok" | "error";
    /** Absolute path of the SQLite file; null on a shared Sift, which names no path. */
    path: string | null;
    /** Number of migrations applied to it. */
    migrations: number;
    /** Set when status is "error". */
    error: string | null;
  };
}

/** GET /api/session: whose token Sift uses. */
export interface SessionResponse {
  viewer: UserRef | null;
  /**
   * Where the token comes from: the `gh` login or GITHUB_TOKEN of one
   * person's Sift, or a sign-in through Sift's GitHub App on a shared one.
   * Null when there is no viewer and for sample data.
   */
  tokenSource: "gh" | "GITHUB_TOKEN" | "sign-in" | null;
  /** "local" for one person's Sift; "server" for a shared one that people sign in to. */
  mode: "local" | "server";
  /**
   * On a shared Sift: the accounts that installed Sift's GitHub App where this
   * person can read something. Private repositories elsewhere are invisible to it.
   * Null on one person's Sift, and when GitHub could not say.
   */
  installations: { account: string; type: "User" | "Organization" }[] | null;
  /** Where to install the App on more accounts; null on one person's Sift. */
  installUrl: string | null;
  /** True for `sift --sample`: everything shown is made up, and the viewer is not the person. */
  sample: boolean;
  /** Why there is no viewer; null when there is one. */
  problem: ApiError | null;
}

export type ApiErrorCode =
  /** The pull request has a newer head than the page that sent the request. Read it again. */
  | "head-moved"
  /** A draft's lines changed in the current diff; it has to be moved or discarded first. */
  | "drafts-outdated"
  /** The lines of a comment are not in the pull request's diff (any more). */
  | "github-line-not-in-diff"
  /** GitHub does not let anyone approve, or request changes on, their own pull request. */
  | "github-own-pull-request"
  /** The person has an unsubmitted review on GitHub, and GitHub allows one. */
  | "github-pending-review"
  /** On a shared Sift: there is no session, or it ended. Sign in again. */
  | "signed-out"
  /** The deployment's limit of runs or of money for the day is reached. */
  | "limit-reached"
  /** No token, or GitHub does not accept it. */
  | "github-auth"
  /** The token may not read this, for example because it lacks a scope or an SSO approval. */
  | "github-forbidden"
  /** It does not exist, or the token may not know that it does. */
  | "github-not-found"
  | "github-rate-limited"
  /** GitHub could not be reached or had a problem of its own. */
  | "github-unavailable";

/** Body of every non-2xx JSON response from the server. */
export interface ApiError {
  /** In words a person can act on. */
  error: string;
  /** Set when the cause is GitHub, or when the page should read the pull request again. */
  code?: ApiErrorCode;
}
