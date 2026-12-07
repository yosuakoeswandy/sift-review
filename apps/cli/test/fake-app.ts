// A stand-in for GitHub's sign-in and for Sift's GitHub App, so that tests of
// a shared Sift need no App, no token and no network. It answers the requests
// `GitHubApp` makes through `fetch`, and makes one `FakeGitHub` per person.

import { createHash, generateKeyPairSync } from "node:crypto";
import { GitHubError, type GitHubClient } from "@sift/github";
import { GitHubApp, type Installation } from "../src/auth/github-app.ts";
import type { SignInSettings } from "../src/config.ts";
import { FakeGitHub, proxy } from "./fake-github.ts";

export const WEB = "https://github.test";
export const API = "https://api.github.test";

let key: string | null = null;
/** An RSA key made once per test file. */
export function privateKey(): string {
  key ??= generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({
    type: "pkcs8",
    format: "pem",
  }) as string;
  return key;
}

export function signInSettings(over: Partial<SignInSettings> = {}): SignInSettings {
  return {
    app: {
      appId: "1",
      clientId: "Iv1.test",
      clientSecret: "client-secret",
      privateKey: privateKey(),
    },
    encryptionKey: Buffer.alloc(32, 7),
    allowedUsers: [],
    allowedOrgs: ["acme"],
    ...over,
  };
}

interface Person {
  github: FakeGitHub;
  installations: Installation[];
}

/** GitHub as far as signing in is concerned. Tests change it directly. */
export class FakeApp {
  now: () => number;
  people = new Map<string, Person>();
  /** Codes handed out by "GitHub" after the person agreed, with the PKCE challenge. */
  #codes = new Map<string, { login: string; challenge: string }>();
  /** Live user tokens, by token. */
  tokens = new Map<string, { login: string; expiresAt: number }>();
  /** Refresh tokens that still work, by token. */
  refreshTokens = new Map<string, string>();
  revoked: string[] = [];
  refreshes = 0;
  /** Installation tokens handed out. */
  installationTokens: { token: string; permissions: unknown }[] = [];
  /** Repositories the App is installed on, "owner/name", with the account type. */
  installedOn = new Map<string, "User" | "Organization">([["acme/shop", "Organization"]]);
  /** When set, the refresh endpoint waits for it. */
  holdRefresh: Promise<unknown> | null = null;
  #counter = 0;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** A person on "GitHub", with the installations of the App they can read. */
  person(login: string, installations: Installation[] = []): FakeGitHub {
    const github = new FakeGitHub();
    github.login = login;
    this.people.set(login, { github, installations });
    return github;
  }

  app(settings: SignInSettings = signInSettings()): GitHubApp {
    return new GitHubApp(settings.app, {
      fetch: this.fetch,
      webUrl: WEB,
      apiUrl: API,
      now: this.now,
    });
  }

  /** The client of a token: the person's FakeGitHub while the token works. */
  createClient = (token: string): GitHubClient => {
    const inner = (): GitHubClient => {
      const live = this.tokens.get(token);
      if (token.startsWith("ghs_")) {
        const found = [...this.people.values()][0];
        if (!found) throw new GitHubError("auth", "No such token.");
        return proxy(found.github);
      }
      if (!live || live.expiresAt <= this.now()) {
        throw new GitHubError("auth", "GitHub does not accept the token.", { status: 401 });
      }
      const person = this.people.get(live.login);
      if (!person) throw new GitHubError("auth", "No such person.");
      return proxy(person.github);
    };
    return new Proxy({} as GitHubClient, {
      get:
        (_target, method: keyof GitHubClient) =>
        (...args: unknown[]) =>
          Promise.resolve().then(() =>
            (inner()[method] as (...a: unknown[]) => Promise<unknown>)(...args),
          ),
    });
  };

  /**
   * What GitHub does when the person agrees: the address it sends them back
   * to, with a code. Takes the address Sift sent them to.
   */
  agree(authorizeUrl: string, login: string): string {
    const url = new URL(authorizeUrl);
    const code = `code-${++this.#counter}`;
    this.#codes.set(code, { login, challenge: url.searchParams.get("code_challenge") ?? "" });
    const back = new URL(url.searchParams.get("redirect_uri") ?? "");
    back.searchParams.set("code", code);
    back.searchParams.set("state", url.searchParams.get("state") ?? "");
    return back.toString();
  }

  /** Make a person's token expire, as eight hours passing would. */
  expire(login: string): void {
    for (const [, live] of this.tokens) if (live.login === login) live.expiresAt = 0;
  }

  #pair(login: string) {
    const n = ++this.#counter;
    const access = `ghu_${login}_${n}`;
    const refresh = `ghr_${login}_${n}`;
    this.tokens.set(access, { login, expiresAt: this.now() + 8 * 3600_000 });
    this.refreshTokens.set(refresh, access);
    return {
      access_token: access,
      expires_in: 28800,
      refresh_token: refresh,
      refresh_token_expires_in: 15897600,
      token_type: "bearer",
      scope: "",
    };
  }

  #user(request: Request): string | null {
    const token = request.headers.get("authorization")?.replace(/^token /, "") ?? "";
    const live = this.tokens.get(token);
    return live && live.expiresAt > this.now() ? live.login : null;
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const json = (body: unknown, status = 200) => Response.json(body, { status });
    const where = `${request.method} ${url.origin}${url.pathname}`;

    if (where === `POST ${WEB}/login/oauth/access_token`) {
      const body = (await request.json()) as Record<string, string>;
      if (body.client_secret !== "client-secret")
        return json({ error: "incorrect_client_credentials" });
      if (body.grant_type === "refresh_token") {
        this.refreshes++;
        if (this.holdRefresh) await this.holdRefresh;
        const old = this.refreshTokens.get(body.refresh_token ?? "");
        if (!old) return json({ error: "bad_refresh_token" });
        // Single use, and the old access token dies with it.
        this.refreshTokens.delete(body.refresh_token ?? "");
        const login = this.tokens.get(old)?.login ?? "";
        this.tokens.delete(old);
        return json(this.#pair(login));
      }
      const code = this.#codes.get(body.code ?? "");
      this.#codes.delete(body.code ?? "");
      const verifier = body.code_verifier ?? "";
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      if (!code || code.challenge !== challenge) return json({ error: "bad_verification_code" });
      return json(this.#pair(code.login));
    }

    if (where === `DELETE ${API}/applications/Iv1.test/token`) {
      const body = (await request.json()) as { access_token: string };
      this.revoked.push(body.access_token);
      this.tokens.delete(body.access_token);
      return new Response(null, { status: 204 });
    }

    if (where === `GET ${API}/user`) {
      const login = this.#user(request);
      if (!login) return json({ message: "Bad credentials" }, 401);
      return json({ login, avatar_url: null });
    }

    if (where === `GET ${API}/user/installations`) {
      const login = this.#user(request);
      if (!login) return json({ message: "Bad credentials" }, 401);
      const list = this.people.get(login)?.installations ?? [];
      return json({
        total_count: list.length,
        installations: list.map((one) => ({
          id: one.id,
          account: { login: one.account, type: one.type },
        })),
      });
    }

    const bearer = request.headers.get("authorization")?.startsWith("Bearer ") ?? false;
    if (where === `GET ${API}/app` && bearer) return json({ slug: "sift-test" });

    const repo = /^\/repos\/([^/]+)\/([^/]+)\/installation$/.exec(url.pathname);
    if (request.method === "GET" && url.origin === API && repo && bearer) {
      const type = this.installedOn.get(`${repo[1]}/${repo[2]}`.toLowerCase());
      if (!type) return json({ message: "Not Found" }, 404);
      return json({ id: 99, account: { login: repo[1], type } });
    }

    if (where === `POST ${API}/app/installations/99/access_tokens` && bearer) {
      const body = (await request.json()) as { permissions?: unknown };
      const token = `ghs_${"x".repeat(379)}${++this.#counter}`;
      this.installationTokens.push({ token, permissions: body.permissions ?? null });
      return json({ token, expires_at: new Date(this.now() + 3600_000).toISOString() }, 201);
    }

    return json({ message: `Not in the stand-in: ${where}` }, 404);
  };
}
