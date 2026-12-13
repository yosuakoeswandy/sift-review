import type {
  ApiError,
  ApiErrorCode,
  DecisionResponseInput,
  DraftCommentEdit,
  DraftCommentInput,
  DraftsResponse,
  FileLinesResponse,
  ReviewInput,
  ThreadInput,
  DecisionResponsesResponse,
  HealthResponse,
  InboxFilters,
  InboxPreferences,
  InboxResponse,
  PersonalSettingsInput,
  PrDetail,
  RepoRef,
  SavedView,
  SavedViewInput,
  SessionResponse,
  SettingsResponse,
  TriageQueueResponse,
  TriageState,
  ViewedStepsResponse,
} from "@sift/api-types";

/** A response from the local server that was not a success. */
export class ApiRequestError extends Error {
  override name = "ApiRequestError";
  readonly status: number;
  /** Set when the cause is GitHub. */
  readonly code: ApiErrorCode | null;

  constructor(status: number, message: string, code: ApiErrorCode | null = null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: {
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiRequestError(0, "Sift is not running. Start it again with the sift command.");
  }
  if (!response.ok) {
    let message = `The Sift server answered ${response.status}.`;
    let code: ApiErrorCode | null = null;
    try {
      const error = (await response.json()) as Partial<ApiError>;
      if (typeof error.error === "string") message = error.error;
      code = error.code ?? null;
    } catch {
      // Not JSON; keep the generic message.
    }
    // A shared Sift whose session ended: loading the page again shows its sign-in.
    if (code === "signed-out") signedOut();
    throw new ApiRequestError(response.status, message, code);
  }
  return response;
}

let leaving = false;

/** Go to the sign-in page, once, coming back here afterwards. */
function signedOut(): void {
  if (leaving || typeof window === "undefined") return;
  leaving = true;
  window.location.reload();
}

async function json<T>(method: string, path: string, body?: unknown): Promise<T> {
  return (await (await send(method, path, body)).json()) as T;
}

const repoPath = ({ owner, name }: RepoRef) =>
  `/api/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

export const api = {
  health: () => json<HealthResponse>("GET", "/api/health"),
  session: () => json<SessionResponse>("GET", "/api/session"),
  /** End the session of a shared Sift. */
  signOut: async () => {
    await send("POST", "/auth/sign-out");
  },
  savePersonalSettings: async (settings: PersonalSettingsInput) => {
    await send("PUT", "/api/settings/personal", settings);
  },
  inbox: () => json<InboxResponse>("GET", "/api/inbox"),
  /** Refresh the inbox from GitHub. The server skips it when it has just done so. */
  syncInbox: (reason: "asked" | "automatic") =>
    json<InboxResponse>("POST", `/api/inbox/sync${reason === "automatic" ? "?auto=1" : ""}`),
  inboxPreferences: () => json<InboxPreferences>("GET", "/api/inbox/preferences"),
  saveInboxFilters: async (filters: InboxFilters) => {
    await send("PUT", "/api/inbox/filters", filters);
  },
  saveView: (view: SavedViewInput) => json<SavedView>("POST", "/api/views", view),
  deleteView: async (id: number) => {
    await send("DELETE", `/api/views/${id}`);
  },
  trackRepo: (repo: RepoRef) => json<InboxResponse>("PUT", `${repoPath(repo)}/tracked`),
  untrackRepo: (repo: RepoRef) => json<InboxResponse>("DELETE", `${repoPath(repo)}/tracked`),
  pullRequest: (repo: RepoRef, number: number, fresh = false) =>
    json<PrDetail>("GET", `${repoPath(repo)}/pulls/${number}${fresh ? "?fresh=1" : ""}`),
  /** The lines of a file as it is at a commit, read from GitHub. */
  fileLines: (repo: RepoRef, sha: string, path: string) =>
    json<FileLinesResponse>(
      "GET",
      `${repoPath(repo)}/commits/${encodeURIComponent(sha)}/file?path=${encodeURIComponent(path)}`,
    ),
  /** Where triage of a pull request stands, from what Sift stored; GitHub is not asked. */
  triageState: (repo: RepoRef, number: number) =>
    json<TriageState>("GET", `${repoPath(repo)}/pulls/${number}/triage`),
  /** Ask for a triage run of the pull request's head. */
  askTriage: (repo: RepoRef, number: number) =>
    json<TriageState>("POST", `${repoPath(repo)}/pulls/${number}/triage`),
  cancelTriage: (repo: RepoRef, number: number) =>
    json<TriageState>("DELETE", `${repoPath(repo)}/pulls/${number}/triage`),
  /** Set or withdraw the person's answer to a decision of one triage. Stored in Sift only. */
  setDecisionResponse: (
    repo: RepoRef,
    number: number,
    triageId: number,
    decisionId: string,
    input: DecisionResponseInput,
  ) =>
    json<DecisionResponsesResponse>(
      "PUT",
      `${repoPath(repo)}/pulls/${number}/triage/${triageId}/decisions/${encodeURIComponent(decisionId)}`,
      input,
    ),
  /** Mark a walkthrough step of one triage as viewed, or unmark it. Stored in Sift only. */
  setStepViewed: (
    repo: RepoRef,
    number: number,
    triageId: number,
    stepId: string,
    viewed: boolean,
  ) =>
    json<ViewedStepsResponse>(
      "PUT",
      `${repoPath(repo)}/pulls/${number}/triage/${triageId}/steps/${encodeURIComponent(stepId)}`,
      { viewed },
    ),
  /** Tick a file as viewed on GitHub, or untick it. Answers with the page read again. */
  setFileViewed: (repo: RepoRef, number: number, path: string, viewed: boolean) =>
    json<PrDetail>("PUT", `${repoPath(repo)}/pulls/${number}/files/viewed`, { path, viewed }),
  /** Add a comment to the person's review. Stored in Sift until the review is submitted. */
  addDraft: (repo: RepoRef, number: number, input: DraftCommentInput) =>
    json<DraftsResponse>("POST", `${repoPath(repo)}/pulls/${number}/drafts`, input),
  editDraft: (repo: RepoRef, number: number, id: number, edit: DraftCommentEdit) =>
    json<DraftsResponse>("PATCH", `${repoPath(repo)}/pulls/${number}/drafts/${id}`, edit),
  deleteDraft: (repo: RepoRef, number: number, id: number) =>
    json<DraftsResponse>("DELETE", `${repoPath(repo)}/pulls/${number}/drafts/${id}`),
  /** A comment on lines or on a file, sent to GitHub at once. Answers with the page read again. */
  addThread: (repo: RepoRef, number: number, input: ThreadInput) =>
    json<PrDetail>("POST", `${repoPath(repo)}/pulls/${number}/threads`, input),
  reply: (repo: RepoRef, number: number, threadId: string, body: string) =>
    json<PrDetail>(
      "POST",
      `${repoPath(repo)}/pulls/${number}/threads/${encodeURIComponent(threadId)}/replies`,
      { body },
    ),
  setResolved: (repo: RepoRef, number: number, threadId: string, resolved: boolean) =>
    json<PrDetail>(
      "PUT",
      `${repoPath(repo)}/pulls/${number}/threads/${encodeURIComponent(threadId)}/resolved`,
      { resolved },
    ),
  /** A comment on the pull request as a whole. */
  addComment: (repo: RepoRef, number: number, body: string) =>
    json<PrDetail>("POST", `${repoPath(repo)}/pulls/${number}/comments`, { body }),
  /** Open a thread on a decision's primary anchor; the person's answer becomes "discuss". */
  discuss: (repo: RepoRef, number: number, triageId: number, decisionId: string, body: string) =>
    json<PrDetail>(
      "POST",
      `${repoPath(repo)}/pulls/${number}/triage/${triageId}/decisions/${encodeURIComponent(decisionId)}/discuss`,
      { body },
    ),
  submitReview: (repo: RepoRef, number: number, input: ReviewInput) =>
    json<PrDetail>("POST", `${repoPath(repo)}/pulls/${number}/reviews`, input),
  triageQueue: () => json<TriageQueueResponse>("GET", "/api/triage/queue"),
  /** @param fresh check the agent tool again instead of using the last check */
  settings: (fresh = false) =>
    json<SettingsResponse>("GET", `/api/settings${fresh ? "?fresh=1" : ""}`),
};
