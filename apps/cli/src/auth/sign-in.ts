// Signing in to a shared Sift with GitHub, signing out, and the pages a person
// sees before they are signed in. These pages are made here, not by the web
// app: without a session nothing else is served.

import { GitHubError } from "@sift/github";
import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { SignInSettings } from "../config.ts";
import { silent, type Logger } from "../log.ts";
import { SignInRefused, type GitHubApp, type Installation, type TokenPair } from "./github-app.ts";
import { pkceChallenge, randomSecret } from "./secrets.ts";
import type { SessionStore } from "./sessions.ts";

/** The session cookie: sent only over HTTPS, only to Sift, never to scripts. */
export const SESSION_COOKIE = "__Host-sift-session";
/** Holds the state of a sign-in in progress, to check it when GitHub sends the person back. */
const STATE_COOKIE = "__Host-sift-sign-in";
/** How long a sign-in may take. */
const SIGN_IN_MS = 10 * 60_000;
const MAX_PENDING = 1000;

export interface SignInDeps {
  app: GitHubApp;
  sessions: SessionStore;
  settings: SignInSettings;
  /** The address people open; GitHub sends them back to it. */
  publicUrl: URL;
  log?: Logger;
  now?: () => number;
}

/** Whether a person may sign in: their login is listed, or the App's installation on a listed organization reaches them. */
export function isAllowed(
  login: string,
  installations: Installation[],
  settings: Pick<SignInSettings, "allowedUsers" | "allowedOrgs">,
): boolean {
  if (settings.allowedUsers.includes(login.toLowerCase())) return true;
  return installations.some(
    (one) =>
      one.type === "Organization" && settings.allowedOrgs.includes(one.account.toLowerCase()),
  );
}

/** A path on Sift to return to after signing in; "/" for anything else. */
export function returnPath(value: string | undefined | null): string {
  if (!value || value.length > 2000) return "/";
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return "/";
  if (value.startsWith("/auth/") || [...value].some((char) => char.charCodeAt(0) < 0x20)) {
    return "/";
  }
  return value;
}

const cookieOptions = (maxAge: number) =>
  ({ path: "/", secure: true, httpOnly: true, sameSite: "Lax", maxAge }) as const;

export function signInRoutes(deps: SignInDeps): Hono {
  const routes = new Hono();
  const log = deps.log ?? silent;
  const now = deps.now ?? Date.now;
  const redirectUri = new URL("/auth/callback", deps.publicUrl).toString();
  /** Sign-ins in progress, by state. */
  const pending = new Map<string, { verifier: string; returnTo: string; until: number }>();

  routes.get("/auth/sign-in", (c) => {
    for (const [state, one] of pending) if (one.until < now()) pending.delete(state);
    while (pending.size >= MAX_PENDING) {
      const oldest = pending.keys().next().value;
      if (oldest === undefined) break;
      pending.delete(oldest);
    }
    const state = randomSecret(24);
    const verifier = randomSecret(48);
    pending.set(state, {
      verifier,
      returnTo: returnPath(c.req.query("return")),
      until: now() + SIGN_IN_MS,
    });
    setCookie(c, STATE_COOKIE, state, cookieOptions(SIGN_IN_MS / 1000));
    return c.redirect(
      deps.app.authorizeUrl({ state, challenge: pkceChallenge(verifier), redirectUri }),
      302,
    );
  });

  routes.get("/auth/callback", async (c) => {
    const state = c.req.query("state") ?? "";
    const cookie = getCookie(c, STATE_COOKIE);
    deleteCookie(c, STATE_COOKIE, { path: "/", secure: true });
    const started = pending.get(state);
    pending.delete(state);
    if (c.req.query("error")) {
      return failed(c, "GitHub did not sign you in to Sift. Try again when you are ready.");
    }
    // The state must be the one this browser started with, or the request is not to be trusted.
    if (!started || !cookie || cookie !== state || started.until < now()) {
      return failed(
        c,
        "This sign-in could not be checked: it took more than ten minutes, or started in another browser. Start again.",
      );
    }
    const code = c.req.query("code");
    if (!code) return failed(c, "GitHub sent no sign-in code. Start again.");

    let pair: TokenPair;
    let viewer: { login: string; avatarUrl: string | null };
    let installations: Installation[];
    try {
      pair = await deps.app.exchange(code, started.verifier, redirectUri);
      viewer = await deps.app.user(pair.accessToken);
      installations = await deps.app.userInstallations(pair.accessToken);
    } catch (error) {
      if (error instanceof SignInRefused) {
        return failed(c, "GitHub did not accept this sign-in. Start again.");
      }
      if (error instanceof GitHubError) {
        return failed(c, `Sift could not finish signing you in: ${error.message} Try again.`);
      }
      throw error;
    }

    if (!isAllowed(viewer.login, installations, deps.settings)) {
      // Nothing about them is kept: the token goes back to GitHub.
      await deps.app.revoke(pair.accessToken);
      log("sign-in.refused", {});
      return page(c, 403, {
        title: "This Sift is not open to your account",
        body: `<p>You signed in to GitHub as <b>${escape(viewer.login)}</b>, and this Sift only lets in the people its owner listed. Sift kept nothing about you.</p>
<p>If you should have access, ask whoever runs this Sift to add your login or your organization. Or <a href="https://github.com/logout">sign out of GitHub</a> and sign in here with another account.</p>`,
      });
    }

    // Signing in again replaces this browser's session; the old one would
    // otherwise keep a renewable token that no cookie reaches any more.
    const previous = deps.sessions.find(getCookie(c, SESSION_COOKIE));
    if (previous) {
      const token = deps.sessions.end(previous.id);
      if (token) await deps.app.revoke(token);
    }
    const secret = deps.sessions.create(viewer, pair);
    setCookie(c, SESSION_COOKIE, secret, cookieOptions(182 * 24 * 3600));
    log("sign-in", { login: viewer.login, installations: installations.length });
    if (installations.length === 0) {
      return notInstalled(
        c,
        viewer.login,
        await deps.app.installUrl().catch(() => null),
        started.returnTo,
      );
    }
    return c.redirect(started.returnTo, 302);
  });

  routes.post("/auth/sign-out", async (c) => {
    const secret = getCookie(c, SESSION_COOKIE);
    deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
    if (secret) {
      const found = deps.sessions.find(secret);
      if (found) {
        const token = deps.sessions.end(found.id);
        if (token) await deps.app.revoke(token);
        log("sign-out", { login: found.userLogin });
      }
    }
    return c.json({ signedOut: true });
  });

  routes.all("/auth/*", (c) => c.json({ error: "Not found" }, 404));
  return routes;
}

/** The page of someone who is not signed in. */
export function signInPage(c: Context, path: string): Response {
  const target = `/auth/sign-in?return=${encodeURIComponent(returnPath(path))}`;
  return page(c, 401, {
    title: "Sign in to Sift",
    body: `<p>Sift shows how risky a pull request is, which files to read closely, and the decisions a reviewer should confirm. Sign in with the GitHub account you review with.</p>
<p><a class="button" href="${escape(target)}">Sign in with GitHub</a></p>
<p class="quiet">Sift reads and writes GitHub as you, through its GitHub App, and sees only the repositories the App is installed on that you can read, plus public ones.</p>`,
  });
}

function notInstalled(c: Context, login: string, installUrl: string | null, returnTo: string) {
  return page(c, 200, {
    title: "Sift's GitHub App is not installed where you are",
    body: `<p>You are signed in as <b>${escape(login)}</b>, but Sift's GitHub App is not installed on any account or organization whose repositories you can read. Sift sees private repositories only where the App is installed; public ones work without it.</p>
${
  installUrl
    ? `<p><a class="button" href="${escape(installUrl)}">Install the App</a></p>
<p class="quiet">Installing on an organization needs its owner, or asks them for you. Then come back and reload.</p>`
    : ""
}
<p><a href="${escape(returnTo)}">Continue to Sift</a></p>`,
  });
}

function failed(c: Context, message: string) {
  return page(c, 400, {
    title: "Sign-in did not work",
    body: `<p>${escape(message)}</p><p><a class="button" href="/auth/sign-in">Sign in again</a></p>`,
  });
}

function page(
  c: Context,
  status: 200 | 400 | 401 | 403,
  { title, body }: { title: string; body: string },
) {
  return c.html(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)} · Sift</title>
<style>
:root { color-scheme: light dark; --bg: #fff; --fg: #1f2328; --muted: #59636e; --line: #d1d9e0; --accent: #1f2328; --on-accent: #fff; }
@media (prefers-color-scheme: dark) { :root { --bg: #0d1117; --fg: #f0f6fc; --muted: #9198a1; --line: #3d444d; --accent: #f0f6fc; --on-accent: #0d1117; } }
body { margin: 0; background: var(--bg); color: var(--fg); font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 34rem; margin: 12vh auto; padding: 0 16px; }
h1 { font-size: 22px; letter-spacing: -0.02em; margin: 0 0 12px; }
p { margin: 0 0 12px; }
a { color: inherit; }
.quiet { color: var(--muted); font-size: 13px; }
.button { display: inline-block; padding: 7px 14px; border-radius: 6px; background: var(--accent); color: var(--on-accent); text-decoration: none; font-weight: 600; }
.brand { font-weight: 700; letter-spacing: -0.02em; margin-bottom: 28px; color: var(--muted); }
</style>
</head>
<body><main><div class="brand">Sift</div><h1>${escape(title)}</h1>
${body}
</main></body>
</html>`,
    status,
  );
}

function escape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
