// Sift's GitHub App: the sign-in flow that gives a token acting as the person,
// renewing that token, and the App's own installation tokens for work with no
// person present. Talks to github.com and api.github.com with `fetch` only.

import { createPrivateKey, createSign, type KeyObject } from "node:crypto";
import { GitHubError } from "@sift/github";

export interface AppSettings {
  /** The App's numeric id. */
  appId: string;
  clientId: string;
  clientSecret: string;
  /** The App's private key, PEM. */
  privateKey: string;
}

export interface AppOptions {
  /** Replaces the global fetch, for tests. */
  fetch?: typeof fetch;
  /** github.com, where people sign in. */
  webUrl?: string;
  /** api.github.com. */
  apiUrl?: string;
  now?: () => number;
}

/** A user token and what renews it. */
export interface TokenPair {
  accessToken: string;
  /** Null when the App's tokens do not expire. */
  accessExpiresAt: Date | null;
  refreshToken: string | null;
  refreshExpiresAt: Date | null;
}

export interface Installation {
  id: number;
  account: string;
  type: "User" | "Organization";
}

/** GitHub refused a code or a refresh token: the person has to sign in again. */
export class SignInRefused extends Error {
  override name = "SignInRefused";
}

const TIMEOUT_MS = 15_000;
/** An installation token is used until this long before it expires. */
const INSTALLATION_MARGIN_MS = 5 * 60_000;

export class GitHubApp {
  readonly settings: AppSettings;
  readonly #fetch: typeof fetch;
  readonly #web: string;
  readonly #api: string;
  readonly #now: () => number;
  readonly #key: KeyObject;
  #slug: Promise<string> | null = null;
  #installationTokens = new Map<string, Promise<{ token: string; expiresAt: number }>>();

  constructor(settings: AppSettings, options: AppOptions = {}) {
    this.settings = settings;
    this.#fetch = options.fetch ?? fetch;
    this.#web = (options.webUrl ?? "https://github.com").replace(/\/$/, "");
    this.#api = (options.apiUrl ?? "https://api.github.com").replace(/\/$/, "");
    this.#now = options.now ?? Date.now;
    this.#key = createPrivateKey(settings.privateKey);
  }

  /** Where to send the person to sign in. */
  authorizeUrl(options: { state: string; challenge: string; redirectUri: string }): string {
    const url = new URL(`${this.#web}/login/oauth/authorize`);
    url.searchParams.set("client_id", this.settings.clientId);
    url.searchParams.set("redirect_uri", options.redirectUri);
    url.searchParams.set("state", options.state);
    url.searchParams.set("code_challenge", options.challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("allow_signup", "false");
    return url.toString();
  }

  /**
   * Trade the code GitHub sent back for a token pair.
   * @throws SignInRefused when GitHub does not take the code; GitHubError when it cannot be reached
   */
  exchange(code: string, verifier: string, redirectUri: string): Promise<TokenPair> {
    return this.#token({ code, code_verifier: verifier, redirect_uri: redirectUri });
  }

  /**
   * Renew a token pair. The old pair stops working at once, so the new one
   * must be stored before it is used.
   * @throws SignInRefused when GitHub does not take the refresh token; GitHubError when it cannot be reached
   */
  refresh(refreshToken: string): Promise<TokenPair> {
    return this.#token({ grant_type: "refresh_token", refresh_token: refreshToken });
  }

  /** Revoke a user token, as far as GitHub lets it. Never throws. */
  async revoke(accessToken: string): Promise<void> {
    const basic = Buffer.from(`${this.settings.clientId}:${this.settings.clientSecret}`).toString(
      "base64",
    );
    await this.#request(`${this.#api}/applications/${this.settings.clientId}/token`, {
      method: "DELETE",
      headers: { authorization: `Basic ${basic}`, "content-type": "application/json" },
      body: JSON.stringify({ access_token: accessToken }),
    }).catch(() => undefined);
  }

  /** Who a user token belongs to. */
  async user(accessToken: string): Promise<{ login: string; avatarUrl: string | null }> {
    const body = (await this.#call(`/user`, `token ${accessToken}`)) as {
      login?: unknown;
      avatar_url?: unknown;
    };
    if (typeof body.login !== "string") {
      throw new GitHubError("unavailable", "GitHub did not say who signed in.");
    }
    return {
      login: body.login,
      avatarUrl: typeof body.avatar_url === "string" ? body.avatar_url : null,
    };
  }

  /** The App's installations where this person can read at least one repository. */
  async userInstallations(accessToken: string): Promise<Installation[]> {
    const found: Installation[] = [];
    for (let page = 1; page <= 10; page++) {
      const body = (await this.#call(
        `/user/installations?per_page=100&page=${page}`,
        `token ${accessToken}`,
      )) as { installations?: { id: number; account?: { login?: string; type?: string } }[] };
      const list = body.installations ?? [];
      for (const one of list) {
        const login = one.account?.login;
        if (typeof login !== "string") continue;
        found.push({
          id: one.id,
          account: login,
          type: one.account?.type === "Organization" ? "Organization" : "User",
        });
      }
      if (list.length < 100) break;
    }
    return found;
  }

  /** The App's name in its addresses, such as github.com/apps/<slug>. */
  slug(): Promise<string> {
    this.#slug ??= (async () => {
      const body = (await this.#call(`/app`, `Bearer ${this.jwt()}`)) as { slug?: unknown };
      if (typeof body.slug !== "string") {
        throw new GitHubError("unavailable", "GitHub did not say the App's name.");
      }
      return body.slug;
    })().catch((error: unknown) => {
      this.#slug = null;
      throw error;
    });
    return this.#slug;
  }

  /** Where a person installs the App on more accounts or repositories. */
  async installUrl(): Promise<string> {
    return `${this.#web}/apps/${await this.slug()}/installations/new`;
  }

  /**
   * A token of the App's installation that covers a repository, for work with
   * no person present. Kept until shortly before it expires.
   * @param permissions narrower permissions, such as Copilot requests only
   * @param organizationOnly refuse an installation on a personal account
   * @param fresh make a new token, with its whole hour left, and keep it for nobody else
   * @throws GitHubError "not-found" when the App is not installed there
   */
  async installationToken(
    owner: string,
    name: string,
    options: {
      permissions?: Record<string, string>;
      organizationOnly?: boolean;
      fresh?: boolean;
    } = {},
  ): Promise<string> {
    const { fresh, ...kept } = options;
    const key = `${owner}/${name}`.toLowerCase() + JSON.stringify(kept);
    const cached = fresh ? undefined : this.#installationTokens.get(key);
    if (cached) {
      const token = await cached.catch(() => null);
      if (token && token.expiresAt - INSTALLATION_MARGIN_MS > this.#now()) return token.token;
    }
    const request = (async () => {
      const app = `Bearer ${this.jwt()}`;
      const installation = (await this.#call(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/installation`,
        app,
      ).catch((error: unknown) => {
        if (error instanceof GitHubError && error.kind === "not-found") {
          throw new GitHubError(
            "not-found",
            `Sift's GitHub App is not installed on ${owner}/${name}.`,
            { status: 404 },
          );
        }
        throw error;
      })) as { id?: number; account?: { type?: string } };
      if (kept.organizationOnly && installation.account?.type !== "Organization") {
        throw new GitHubError(
          "forbidden",
          `Sift's GitHub App is installed on ${owner}'s personal account. This needs an installation on an organization.`,
        );
      }
      const body = (await this.#call(`/app/installations/${installation.id}/access_tokens`, app, {
        method: "POST",
        body: JSON.stringify(kept.permissions ? { permissions: kept.permissions } : {}),
      })) as { token?: unknown; expires_at?: unknown };
      if (typeof body.token !== "string") {
        throw new GitHubError("unavailable", "GitHub did not give an installation token.");
      }
      const expiresAt =
        typeof body.expires_at === "string" ? Date.parse(body.expires_at) : this.#now() + 3600_000;
      return { token: body.token, expiresAt };
    })();
    if (fresh) return (await request).token;
    this.#installationTokens.set(key, request);
    request.catch(() => {
      if (this.#installationTokens.get(key) === request) this.#installationTokens.delete(key);
    });
    return (await request).token;
  }

  /** A JSON web token that proves Sift is the App, for ten minutes at most. */
  jwt(): string {
    const now = Math.floor(this.#now() / 1000);
    const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    // A minute in the past, against clocks that differ.
    const unsigned = `${part({ alg: "RS256", typ: "JWT" })}.${part({
      iat: now - 60,
      exp: now + 9 * 60,
      iss: this.settings.clientId,
    })}`;
    const signature = createSign("RSA-SHA256").update(unsigned).sign(this.#key, "base64url");
    return `${unsigned}.${signature}`;
  }

  async #token(params: Record<string, string>): Promise<TokenPair> {
    const response = await this.#request(`${this.#web}/login/oauth/access_token`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({
        client_id: this.settings.clientId,
        client_secret: this.settings.clientSecret,
        ...params,
      }),
    });
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (typeof body.access_token !== "string") {
      // GitHub answers a refused code or refresh token with 200 and an `error`.
      if (typeof body.error === "string" || response.status === 400 || response.status === 401) {
        throw new SignInRefused(
          typeof body.error_description === "string"
            ? body.error_description
            : `GitHub refused the sign-in (${String(body.error ?? response.status)}).`,
        );
      }
      throw new GitHubError(
        "unavailable",
        `GitHub's sign-in answered with status ${response.status}.`,
      );
    }
    const now = this.#now();
    const seconds = (value: unknown) =>
      typeof value === "number" && value > 0 ? new Date(now + value * 1000) : null;
    return {
      accessToken: body.access_token,
      accessExpiresAt: seconds(body.expires_in),
      refreshToken: typeof body.refresh_token === "string" ? body.refresh_token : null,
      refreshExpiresAt: seconds(body.refresh_token_expires_in),
    };
  }

  async #call(path: string, authorization: string, init: RequestInit = {}): Promise<unknown> {
    const response = await this.#request(`${this.#api}${path}`, {
      ...init,
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        authorization,
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });
    if (response.status === 401) {
      throw new GitHubError("auth", "GitHub does not accept the token.", { status: 401 });
    }
    if (response.status === 404) {
      throw new GitHubError("not-found", "Not found on GitHub.", { status: 404 });
    }
    if (response.status === 403 || response.status === 429) {
      throw new GitHubError("forbidden", `GitHub refused the request (${response.status}).`, {
        status: response.status,
      });
    }
    if (!response.ok) {
      throw new GitHubError("unavailable", `GitHub answered with status ${response.status}.`, {
        status: response.status,
      });
    }
    return response.json();
  }

  async #request(url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.#fetch(url, {
        ...init,
        headers: { "user-agent": "sift", ...(init.headers as Record<string, string>) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GitHubError("unavailable", "GitHub could not be reached.");
    }
  }
}
