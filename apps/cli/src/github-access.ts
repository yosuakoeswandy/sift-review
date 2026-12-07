// Whose GitHub account Sift acts as. One person's Sift uses the token of
// `gh` or GITHUB_TOKEN (`TokenAccess`); a shared Sift uses each signed-in
// person's own token (`PersonAccess` in `auth/access.ts`). Both are a `GitHubAccess`.

import type { ApiError, UserRef } from "@sift/api-types";
import {
  createGitHubClient,
  findToken,
  GitHubError,
  type FoundToken,
  type GitHubClient,
} from "@sift/github";

export interface GitHubSession {
  client: GitHubClient;
  viewer: UserRef;
  tokenSource: FoundToken["source"] | "sign-in";
}

/** How Sift reaches GitHub as one person. */
export interface GitHubAccess {
  /**
   * The current session.
   * @throws GitHubError when there is no usable token or GitHub cannot say whose it is
   */
  session(): Promise<GitHubSession>;
  /**
   * The token itself, for Sift's own git commands, which take it in their
   * environment. Never store it, log it or pass it to the agent.
   * @throws GitHubError when there is no usable token
   */
  token(): Promise<string>;
  /** Run something with the session. After GitHub refuses the token, the next call looks again. */
  use<T>(work: (session: GitHubSession) => Promise<T>): Promise<T>;
}

export interface GitHubAccessOptions {
  findToken?: () => Promise<FoundToken>;
  createClient?: (token: string) => GitHubClient;
  now?: () => number;
}

const RECHECK_MS = 60_000;

/**
 * The token of one person's Sift. It is looked up again once a minute, so
 * signing in, signing out or switching accounts with `gh` takes effect without
 * restarting Sift. It is never stored.
 */
export class TokenAccess implements GitHubAccess {
  readonly #findToken: () => Promise<FoundToken>;
  readonly #createClient: (token: string) => GitHubClient;
  readonly #now: () => number;
  #current: (GitHubSession & { token: string }) | null = null;
  #checkedAt = 0;
  #pending: Promise<GitHubSession> | null = null;

  constructor(options: GitHubAccessOptions = {}) {
    this.#findToken = options.findToken ?? (() => findToken());
    this.#createClient = options.createClient ?? ((token) => createGitHubClient(token));
    this.#now = options.now ?? Date.now;
  }

  /**
   * The current session.
   * @throws GitHubError when there is no usable token or GitHub cannot say whose it is
   */
  async session(): Promise<GitHubSession> {
    if (this.#current && this.#now() - this.#checkedAt < RECHECK_MS) return this.#current;
    this.#pending ??= this.#check().finally(() => {
      this.#pending = null;
    });
    return this.#pending;
  }

  /**
   * The token itself, for Sift's own git commands, which take it in their
   * environment. Never store it, log it or pass it to the agent.
   * @throws GitHubError when there is no usable token
   */
  async token(): Promise<string> {
    const session = await this.session();
    const current = this.#current;
    if (!current || current.client !== session.client) {
      throw new GitHubError("auth", "The GitHub account changed while Sift was reading it.");
    }
    return current.token;
  }

  /** Run something with the session. After GitHub refuses the token, the next call looks it up again. */
  async use<T>(work: (session: GitHubSession) => Promise<T>): Promise<T> {
    const session = await this.session();
    try {
      return await work(session);
    } catch (error) {
      if (error instanceof GitHubError && error.kind === "auth") {
        // Unless somebody already replaced it.
        if (this.#current === session) this.#current = null;
      }
      throw error;
    }
  }

  async #check(): Promise<GitHubSession> {
    let found: FoundToken;
    try {
      found = await this.#findToken();
    } catch (error) {
      // Signed out since the last check.
      this.#current = null;
      throw error;
    }
    const { token, source } = found;
    if (this.#current?.token !== token) {
      this.#current = null;
      const client = this.#createClient(token);
      this.#current = { token, tokenSource: source, client, viewer: await client.viewer() };
    }
    this.#checkedAt = this.#now();
    return this.#current;
  }
}

/** A GitHub problem as the web app gets it. */
export function githubApiError(error: GitHubError): ApiError {
  return { error: error.message, code: `github-${error.kind}` };
}

const STATUS = {
  auth: 401,
  forbidden: 403,
  "not-found": 404,
  "rate-limited": 429,
  unavailable: 502,
  "line-not-in-diff": 409,
  "own-pull-request": 403,
  "pending-review": 409,
} as const;

export function githubStatus(error: GitHubError) {
  return STATUS[error.kind];
}
