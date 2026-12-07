import type { ApiError, HealthResponse } from "@sift/api-types";
import { Hono } from "hono";
import { apiRoutes, errorResponse } from "./api.ts";
import { databaseState, type Store } from "./db/open.ts";
import type { GitHubAccess } from "./github-access.ts";
import type { Inbox } from "./inbox.ts";
import { silent, type Logger } from "./log.ts";
import type { PullRequestDetails } from "./pull-request-detail.ts";
import { staticFiles } from "./static.ts";
import type { TriageQueue } from "./triage/queue.ts";

export interface AppDeps {
  version: string;
  store: Store;
  /** Folder of the built web app. */
  webDir: string;
  access: GitHubAccess;
  inbox: Inbox;
  details: PullRequestDetails;
  triage: TriageQueue;
  /** True when `access` is the stand-in of sample mode. */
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
  // Localhost, and the host of the address people open.
  const hosts = new Set(LOCAL_HOSTS);
  if (deps.publicUrl) hosts.add(deps.publicUrl.hostname.toLowerCase());
  const refusal = deps.publicUrl
    ? `Sift only answers at ${deps.publicUrl.origin}.`
    : "Sift only answers on localhost.";

  // Sift only answers requests addressed to it. This stops another website
  // from reaching the API through a DNS name that points here.
  app.use(async (c, next) => {
    if (!hosts.has(hostName(c.req.header("host")).toLowerCase())) {
      return c.json<ApiError>({ error: refusal }, 403);
    }
    await next();
    c.header("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  });

  // A page of any website can send requests to localhost. It cannot read the
  // answers, but it must not be able to change anything either.
  app.use("/api/*", async (c, next) => {
    const changes = c.req.method !== "GET" && c.req.method !== "HEAD";
    if (changes && fromAnotherSite(c.req.header("sec-fetch-site"), c.req.header("origin"), hosts)) {
      return c.json<ApiError>({ error: "Sift only takes requests from its own page." }, 403);
    }
    await next();
    // Answers hold private code and change all the time.
    c.header("Cache-Control", "no-store");
  });

  app.get("/api/health", (c) => {
    const database = databaseState(deps.store);
    const body: HealthResponse = { status: database.status, version: deps.version, database };
    return c.json(body, database.status === "ok" ? 200 : 503);
  });

  app.route("/api", apiRoutes(deps));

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
