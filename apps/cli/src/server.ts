import type { ApiError, HealthResponse } from "@sift/api-types";
import { Hono, type Context } from "hono";
import { getCookie } from "hono/cookie";
import { apiRoutes, errorResponse, type SharedDeps } from "./api.ts";
import type { SessionStore } from "./auth/sessions.ts";
import {
  isAllowed,
  SESSION_COOKIE,
  signInPage,
  signInRoutes,
  type SignInDeps,
} from "./auth/sign-in.ts";
import { databaseState, type Store } from "./db/open.ts";
import { silent, type Logger } from "./log.ts";
import type { People, Person } from "./people.ts";
import { staticFiles } from "./static.ts";
import type { TriageQueue } from "./triage/queue.ts";

/** What a shared Sift that people sign in to adds. */
export interface SharedApp extends SharedDeps {
  people: People;
  sessions: SessionStore;
  signIn: SignInDeps;
}

export interface AppDeps {
  version: string;
  store: Store;
  /** Folder of the built web app. */
  webDir: string;
  /** The one person of one person's Sift. Unused when `shared` is set. */
  person: Person | null;
  /** Set on a shared Sift: every request then needs a session. */
  shared?: SharedApp | null;
  triage: TriageQueue;
  /** True when GitHub is the stand-in of sample mode. */
  sample?: boolean;
  /** The address people open, when it is not localhost. Its host is answered too. */
  publicUrl?: URL;
  log?: Logger;
}

/**
 * What a page served by Sift may load: only what Sift itself serves. The
 * Markdown on the page is limited to an allowlist that loads nothing; this
 * makes the browser hold to that even if the list has a hole. Inline styles
 * stay allowed, because React and Radix set them; whatever a style could load
 * falls under img-src or font-src.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self'",
  "font-src 'self'",
  "media-src 'none'",
  "connect-src 'self'",
  "frame-src 'none'",
  "object-src 'none'",
  "worker-src 'none'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Where a request's person is kept in its context. */
const PERSON = "person";

/** The host name of a Host header, without the port. */
function hostName(header: string | undefined): string {
  if (!header) return "";
  if (header.startsWith("[")) return header.slice(0, header.indexOf("]") + 1);
  return header.split(":")[0] ?? "";
}

/** True for a request that a page of another website sent through the person's browser. */
function fromAnotherSite(
  site: string | undefined,
  origin: string | undefined,
  hosts: ReadonlySet<string>,
): boolean {
  // Browsers set this header themselves. "none" is the person, for example typing an address.
  if (site !== undefined) return site !== "same-origin" && site !== "none";
  if (origin === undefined) return false;
  try {
    return !hosts.has(new URL(origin).hostname.toLowerCase());
  } catch {
    return true;
  }
}

/**
 * The HTTP application: the API under /api and the web app everywhere else.
 */
export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const log = deps.log ?? silent;
  const shared = deps.shared ?? null;
  // Localhost, and the host of the address people open.
  const hosts = new Set(LOCAL_HOSTS);
  if (deps.publicUrl) hosts.add(deps.publicUrl.hostname.toLowerCase());
  const refusal = deps.publicUrl
    ? `Sift only answers at ${deps.publicUrl.origin}.`
    : "Sift only answers on localhost.";

  // Sift only answers requests addressed to it. This stops another website
  // from reaching the API through a DNS name that points here.
  app.use(async (c, next) => {
    // A load balancer's probe addresses Sift by its own name for it.
    const probe = c.req.path === "/api/health" && c.req.method === "GET";
    if (!probe && !hosts.has(hostName(c.req.header("host")).toLowerCase())) {
      return c.json<ApiError>({ error: refusal }, 403);
    }
    await next();
    c.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  });

  // A shared Sift on this machine answers at localhost and 127.0.0.1 alike,
  // but its cookies belong to one of them, and GitHub sends people back to the
  // public address. Pages opened at the other name go to the public address.
  // Only on loopback: behind a proxy that rewrites Host this could loop.
  const publicUrl = deps.publicUrl;
  if (shared && publicUrl && LOCAL_HOSTS.has(publicUrl.hostname.toLowerCase())) {
    app.use(async (c, next) => {
      const url = new URL(c.req.url);
      const page = c.req.method === "GET" && !url.pathname.startsWith("/api/");
      if (page && url.host !== publicUrl.host) {
        return c.redirect(new URL(`${url.pathname}${url.search}`, publicUrl).toString(), 302);
      }
      await next();
    });
  }

  // A page of any website can send requests to localhost. It cannot read the
  // answers, but it must not be able to change anything either.
  const guard = async (c: Context, next: () => Promise<void>) => {
    const changes = c.req.method !== "GET" && c.req.method !== "HEAD";
    if (changes && fromAnotherSite(c.req.header("sec-fetch-site"), c.req.header("origin"), hosts)) {
      return c.json<ApiError>({ error: "Sift only takes requests from its own page." }, 403);
    }
    await next();
    // Answers hold private code and change all the time.
    c.header("Cache-Control", "no-store");
  };
  app.use("/api/*", guard);
  app.use("/auth/*", guard);

  app.get("/api/health", (c) => {
    const database = databaseState(deps.store);
    // A shared Sift, or a request addressed to another name, gets no file and
    // no reason: anybody can ask this, a page of another website included.
    const ours = hosts.has(hostName(c.req.header("host")).toLowerCase());
    const shown =
      shared || !ours
        ? {
            ...database,
            path: null,
            error: database.error === null ? null : "The database cannot be read.",
          }
        : database;
    const body: HealthResponse = {
      status: database.status,
      version: deps.version,
      database: shown,
    };
    return c.json(body, database.status === "ok" ? 200 : 503);
  });

  let person: (c: Context) => Person;
  if (shared) {
    app.route("/", signInRoutes(shared.signIn));
    const { settings } = shared.signIn;
    /**
     * Whether a session's person is still let in: the allow list may have
     * changed since they signed in, or they may have left an organization on
     * it. A session whose person is not ends. When GitHub cannot say, it stands.
     */
    const stillAllowed = async (found: { id: string; userLogin: string }) => {
      // A listed login needs no question to GitHub.
      if (isAllowed(found.userLogin, [], settings)) return true;
      if (settings.allowedOrgs.length > 0) {
        let installations;
        try {
          installations = await shared.installations(
            shared.people.get(found.userLogin),
            found.userLogin,
          );
        } catch {
          return true;
        }
        if (isAllowed(found.userLogin, installations, settings)) return true;
      }
      await shared.sessions.endAndRevoke(found.id);
      log("session.ended", { login: found.userLogin, reason: "not-allowed" });
      return false;
    };
    // Without a session, nothing but the sign-in page.
    app.use(async (c, next) => {
      const found = shared.sessions.find(getCookie(c, SESSION_COOKIE));
      if (!found || !(await stillAllowed(found))) {
        if (c.req.path.startsWith("/api/")) {
          return c.json<ApiError>({ error: "Sign in to Sift.", code: "signed-out" }, 401);
        }
        const url = new URL(c.req.url);
        return signInPage(c, `${url.pathname}${url.search}`);
      }
      c.set(PERSON as never, shared.people.get(found.userLogin) as never);
      await next();
    });
    person = (c) => c.get(PERSON as never) as Person;
  } else {
    const one = deps.person;
    if (!one) throw new Error("createApp needs a person or a shared Sift.");
    person = () => one;
  }

  app.route(
    "/api",
    apiRoutes({ store: deps.store, triage: deps.triage, sample: deps.sample, person, shared }),
  );

  app.all("/api/*", (c) => c.json<ApiError>({ error: "Not found" }, 404));

  app.get("*", staticFiles(deps.webDir));

  app.notFound((c) => c.json<ApiError>({ error: "Not found" }, 404));
  app.onError((error, c) => {
    const response = errorResponse(c, error);
    if (response.status >= 500) {
      log("request.failed", { method: c.req.method, path: c.req.path, status: response.status });
    }
    return response;
  });

  return app;
}
