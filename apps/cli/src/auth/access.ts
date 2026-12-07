// GitHub access on a shared Sift: as a signed-in person, with their own token,
// or as Sift's GitHub App, with an installation token, for work no person is
// present for.

import { createGitHubClient, GitHubError, type GitHubClient } from "@sift/github";
import type { GitHubAccess, GitHubSession } from "../github-access.ts";
import type { GitHubApp } from "./github-app.ts";
import { SignedOutError, type LiveSession, type SessionStore } from "./sessions.ts";

export type ClientFactory = (token: string) => GitHubClient;

export const appClient: ClientFactory = (token) => createGitHubClient(token, { tokenKind: "app" });

/** One signed-in person, with the session they used last. */
export class PersonAccess implements GitHubAccess {
  readonly login: string;
  readonly #sessions: SessionStore;
  readonly #createClient: ClientFactory;
  /** One client per token: a client holds nothing of another's. */
  #client: { token: string; client: GitHubClient } | null = null;

  constructor(login: string, sessions: SessionStore, createClient: ClientFactory = appClient) {
    this.login = login;
    this.#sessions = sessions;
    this.#createClient = createClient;
  }

  async session(): Promise<GitHubSession> {
    return this.#toSession(await this.#sessions.current(this.login));
  }

  async token(): Promise<string> {
    return (await this.#sessions.current(this.login)).accessToken;
  }

  /**
   * Run something as the person. When GitHub refuses the token, it is renewed
   * once and the work runs again; when that fails, the session ends and the
   * work runs once with the person's next session, if they have one.
   */
  async use<T>(work: (session: GitHubSession) => Promise<T>): Promise<T> {
    const live = await this.#sessions.current(this.login);
    try {
      return await work(this.#toSession(live));
    } catch (error) {
      if (
        !(error instanceof GitHubError) ||
        error.kind !== "auth" ||
        error instanceof SignedOutError
      ) {
        throw error;
      }
      let renewed: LiveSession;
      try {
        renewed = await this.#sessions.renew(live);
      } catch (renewal) {
        if (!(renewal instanceof SignedOutError)) throw renewal;
        renewed = await this.#sessions.current(this.login);
      }
      return work(this.#toSession(renewed));
    }
  }

  #toSession(live: LiveSession): GitHubSession {
    if (this.#client?.token !== live.accessToken) {
      this.#client = { token: live.accessToken, client: this.#createClient(live.accessToken) };
    }
    return { client: this.#client.client, viewer: live.viewer, tokenSource: "sign-in" };
  }
}

/**
 * Sift's GitHub App on one repository, with an installation token: for runs
 * nobody present asked for. It acts as the App, not as a person.
 */
export class InstallationAccess implements GitHubAccess {
  readonly #app: GitHubApp;
  readonly #owner: string;
  readonly #name: string;
  readonly #createClient: ClientFactory;
  #client: { token: string; client: GitHubClient } | null = null;

  constructor(
    app: GitHubApp,
    owner: string,
    name: string,
    createClient: ClientFactory = appClient,
  ) {
    this.#app = app;
    this.#owner = owner;
    this.#name = name;
    this.#createClient = createClient;
  }

  async session(): Promise<GitHubSession> {
    const token = await this.token();
    if (this.#client?.token !== token) {
      this.#client = { token, client: this.#createClient(token) };
    }
    const slug = await this.#app.slug();
    return {
      client: this.#client.client,
      viewer: { login: `${slug}[bot]`, avatarUrl: null },
      tokenSource: "sign-in",
    };
  }

  token(): Promise<string> {
    return this.#app.installationToken(this.#owner, this.#name);
  }

  async use<T>(work: (session: GitHubSession) => Promise<T>): Promise<T> {
    return work(await this.session());
  }
}

/**
 * A run a person caused: as them while their session lasts, then as Sift's
 * GitHub App. A run that waited in the queue still runs after its person
 * signed out; they were allowed to ask for it when they did.
 */
export class RunAccess implements GitHubAccess {
  readonly #person: GitHubAccess;
  readonly #app: GitHubAccess;

  constructor(person: GitHubAccess, app: GitHubAccess) {
    this.#person = person;
    this.#app = app;
  }

  session(): Promise<GitHubSession> {
    return this.#either((access) => access.session());
  }

  token(): Promise<string> {
    return this.#either((access) => access.token());
  }

  use<T>(work: (session: GitHubSession) => Promise<T>): Promise<T> {
    return this.#either((access) => access.use(work));
  }

  async #either<T>(call: (access: GitHubAccess) => Promise<T>): Promise<T> {
    try {
      return await call(this.#person);
    } catch (error) {
      if (!(error instanceof SignedOutError)) throw error;
      return call(this.#app);
    }
  }
}
