import { GraphqlResponseError } from "@octokit/graphql";
import { RequestError } from "@octokit/request-error";

export type GitHubErrorKind =
  | "auth"
  | "forbidden"
  | "not-found"
  | "rate-limited"
  /** GitHub cannot be reached or has a problem of its own. */
  | "unavailable"
  /** A comment's lines are not part of the pull request's diff (any more). */
  | "line-not-in-diff"
  /** Approving, or requesting changes on, one's own pull request. */
  | "own-pull-request"
  /** The person already has an unsubmitted review of the pull request. */
  | "pending-review";

/** A GitHub problem, in words a person can act on. The message never contains the token. */
export class GitHubError extends Error {
  override name = "GitHubError";
  readonly kind: GitHubErrorKind;
  /** When to try again; set for a rate limit. */
  readonly retryAt: Date | null;
  /** The HTTP status, when there was a response. */
  readonly status: number | null;

  constructor(
    kind: GitHubErrorKind,
    message: string,
    options: { retryAt?: Date | null; status?: number | null } = {},
  ) {
    super(message);
    this.kind = kind;
    this.retryAt = options.retryAt ?? null;
    this.status = options.status ?? null;
  }
}

type Headers = Record<string, string | number | undefined>;

/** When a rate limit ends, from the response headers; one minute from now when they do not say. */
function retryAt(headers: Headers, now: number): Date {
  const after = Number(headers["retry-after"]);
  if (headers["retry-after"] !== undefined && Number.isFinite(after)) {
    return new Date(now + after * 1000);
  }
  const reset = Number(headers["x-ratelimit-reset"]);
  if (String(headers["x-ratelimit-remaining"]) === "0" && Number.isFinite(reset)) {
    return new Date(Math.max(reset * 1000, now));
  }
  return new Date(now + 60_000);
}

function rateLimited(headers: Headers, now: number, status: number | null): GitHubError {
  return new GitHubError("rate-limited", "GitHub's rate limit for your account is used up.", {
    retryAt: retryAt(headers, now),
    status,
  });
}

/** Whether a GraphQL error of this type says that the token may not read something. */
export function isWithheld(type: string | undefined): boolean {
  return type === "NOT_FOUND" || type === "FORBIDDEN" || type === "INSUFFICIENT_SCOPES";
}

/** Sort any error thrown by Octokit into a GitHubError. */
export function toGitHubError(error: unknown, now: number = Date.now()): GitHubError {
  if (error instanceof GitHubError) return error;

  if (error instanceof GraphqlResponseError) {
    const headers = error.headers as Headers;
    const errors = (error.errors ?? []) as { type?: string; message: string }[];
    // What the token may not read is only the cause when nothing else went wrong.
    const main =
      errors.find((e) => e.type?.startsWith("RATE_LIMIT")) ??
      errors.find((e) => !isWithheld(e.type)) ??
      errors[0];
    const message = main?.message ?? "GitHub answered with an error.";
    switch (main?.type) {
      case "RATE_LIMITED":
      case "RATE_LIMIT":
        return rateLimited(headers, now, 200);
      case "NOT_FOUND":
        return new GitHubError("not-found", message, { status: 200 });
      case "FORBIDDEN":
      case "INSUFFICIENT_SCOPES":
        return new GitHubError("forbidden", message, { status: 200 });
      default:
        return new GitHubError("unavailable", message, { status: 200 });
    }
  }

  if (error instanceof RequestError) {
    const { status } = error;
    const headers = (error.response?.headers ?? {}) as Headers;
    if (status === 401) {
      return new GitHubError(
        "auth",
        "GitHub does not accept the token. Run `gh auth login`, or replace GITHUB_TOKEN.",
        { status },
      );
    }
    if (
      status === 429 ||
      (status === 403 &&
        (headers["retry-after"] !== undefined ||
          String(headers["x-ratelimit-remaining"]) === "0" ||
          /rate limit/i.test(error.message)))
    ) {
      return rateLimited(headers, now, status);
    }
    if (status === 403) return new GitHubError("forbidden", error.message, { status });
    if (status === 404) return new GitHubError("not-found", "Not found on GitHub.", { status });
    if (error.response === undefined) {
      return new GitHubError("unavailable", "GitHub could not be reached.");
    }
    return new GitHubError("unavailable", `GitHub answered with status ${status}.`, { status });
  }

  return new GitHubError("unavailable", "GitHub could not be reached.");
}
