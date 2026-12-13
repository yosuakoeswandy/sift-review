// A shared Sift: signing in with GitHub, several people, and who may see what.
// GitHub's sign-in and Sift's GitHub App are the stand-in in fake-app.ts.

import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { fakeProvider } from "@sift/agent";
import type {
  InboxResponse,
  SessionResponse,
  SettingsResponse,
  Triage,
  TriageQueueResponse,
} from "@sift/api-types";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Cipher, hashSecret } from "../src/auth/secrets.ts";
import { defaultConfig, type SignInSettings } from "../src/config.ts";
import * as schema from "../src/db/schema.ts";
import { saveSnapshot } from "../src/pull-request-store.ts";
import { start, type Running } from "../src/start.ts";
import { ingest } from "../src/triage/ingest.ts";
import { FakeApp, signInSettings, WEB } from "./fake-app.ts";
import { fakeAccess, snapshot } from "./fake-github.ts";

const FIXTURE = fileURLToPath(new URL("../../../fixtures/acme-shop-88/", import.meta.url));
const fixture = (name: string) => readFileSync(join(FIXTURE, name), "utf8");
const TRIAGE = JSON.parse(fixture("sift-triage.json")) as Triage;
const HEAD = TRIAGE.pr.headSha;
const PULL = "/api/repos/acme/shop/pulls/88";
const ACME = [{ id: 99, account: "acme", type: "Organization" as const }];

let dir: string;
let fake: FakeApp;
let running: Running;
let base: string;

async function startShared(
  settings: SignInSettings = signInSettings(),
  auto = false,
  publicUrl = new URL("https://sift.test"),
) {
  const config = defaultConfig();
  config.triage.auto = auto;
  running = await start({
    dataDir: join(dir, "data"),
    port: 0,
    webDir: join(dir, "web"),
    settings: { config, origin: { source: "environment" } },
    publicUrl,
    signIn: { settings, app: fake.app(settings), createClient: fake.createClient },
    // No run starts: the agent tool "is not installed".
    triage: {
      providers: () =>
        fakeProvider({
          rounds: [],
          check: { ok: false, failure: { kind: "not-installed", message: "Not in these tests." } },
        }),
    },
  });
  base = `http://127.0.0.1:${running.port}`;
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sift-sign-in-"));
  mkdirSync(join(dir, "web"));
  writeFileSync(join(dir, "web", "index.html"), "<!doctype html><title>Sift web app</title>");
  fake = new FakeApp();
});

afterEach(async () => {
  await running?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** The cookies a response sets, as "name=value" by name. */
function cookies(response: Response): Map<string, string> {
  const found = new Map<string, string>();
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(";")[0] ?? "";
    const at = pair.indexOf("=");
    found.set(pair.slice(0, at), line);
  }
  return found;
}

const value = (line: string | undefined) => (line ?? "").split(";")[0] ?? "";

/** Go through the sign-in as a browser would. Returns the callback's response and the session cookie. */
async function signIn(login: string, returnTo = "/", session?: string) {
  const start = await fetch(`${base}/auth/sign-in?return=${encodeURIComponent(returnTo)}`, {
    redirect: "manual",
  });
  const stateCookie = value(cookies(start).get("__Host-sift-sign-in"));
  const back = new URL(fake.agree(start.headers.get("location") ?? "", login));
  const callback = await fetch(`${base}${back.pathname}${back.search}`, {
    redirect: "manual",
    headers: { cookie: session ? `${stateCookie}; ${session}` : stateCookie },
  });
  return { callback, cookie: value(cookies(callback).get("__Host-sift-session")) };
}

function as(cookie: string) {
  return async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const response = await fetch(`${base}${path}`, {
      method: init.method ?? "GET",
      headers: {
        cookie,
        "sec-fetch-site": "same-origin",
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
    return response;
  };
}

function storeTriage(): number {
  const db = running.store.db;
  const pr = saveSnapshot(db, snapshot(88, { headSha: HEAD }), new Date());
  const run = db
    .insert(schema.triageRuns)
    .values({ pullRequestId: pr.id, headSha: HEAD, requestedBy: "alice", provider: "claude" })
    .returning()
    .get();
  return ingest(db, {
    runId: run.id,
    pullRequestId: pr.id,
    headSha: HEAD,
    baseSha: "base1",
    diffText: fixture("pr.diff"),
    triage: TRIAGE,
    run: {},
    finishedAt: new Date(),
  }).triageId;
}

describe("without a session", () => {
  beforeEach(async () => {
    await startShared();
  });

  it("gets nothing but the sign-in page", async () => {
    for (const path of ["/", "/acme/shop/pull/88", "/assets/index.js", "/settings"]) {
      const response = await fetch(`${base}${path}`);
      expect(response.status).toBe(401);
      const html = await response.text();
      expect(html).toContain("Sign in to Sift");
      expect(html).not.toContain("Sift web app");
    }
    for (const path of [
      "/api/inbox",
      "/api/session",
      `${PULL}`,
      `${PULL}/triage`,
      "/api/settings",
    ]) {
      const response = await fetch(`${base}${path}`);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "Sign in to Sift.", code: "signed-out" });
    }
    // Health probes, from a load balancer with its own name for Sift.
    const health = await fetch(`${base}/api/health`, { headers: { host: "10.0.0.4:7438" } });
    expect(health.status).toBe(200);
    expect(((await health.json()) as { database: { path: unknown } }).database.path).toBeNull();
  });

  it("is sent back to the page it asked for after signing in", async () => {
    fake.person("alice", ACME);
    const page = await fetch(`${base}/acme/shop/pull/88?tab=files`);
    expect(await page.text()).toContain(
      `/auth/sign-in?return=${encodeURIComponent("/acme/shop/pull/88?tab=files")}`,
    );
    const { callback } = await signIn("alice", "/acme/shop/pull/88?tab=files");
    expect(callback.status).toBe(302);
    expect(callback.headers.get("location")).toBe("/acme/shop/pull/88?tab=files");
    // Never to another site.
    const away = await signIn("alice", "//evil.example/x");
    expect(away.callback.headers.get("location")).toBe("/");
  });
});

describe("on this machine", () => {
  it("sends pages opened at another loopback name to the public address", async () => {
    await startShared(signInSettings(), false, new URL("http://localhost:7999"));
    const page = await fetch(`${base}/acme/shop/pull/88?tab=files`, { redirect: "manual" });
    expect(page.status).toBe(302);
    expect(page.headers.get("location")).toBe("http://localhost:7999/acme/shop/pull/88?tab=files");
    const signIn = await fetch(`${base}/auth/sign-in`, { redirect: "manual" });
    expect(signIn.headers.get("location")).toBe("http://localhost:7999/auth/sign-in");
    // The API is answered where it is asked.
    expect((await fetch(`${base}/api/inbox`)).status).toBe(401);
  });
});

describe("signing in", () => {
  beforeEach(async () => {
    await startShared();
  });

  it("sends the person to GitHub with a state and a PKCE challenge, and checks the state on return", async () => {
    fake.person("alice", ACME);
    const response = await fetch(`${base}/auth/sign-in`, { redirect: "manual" });
    expect(response.status).toBe(302);
    const to = new URL(response.headers.get("location") ?? "");
    expect(`${to.origin}${to.pathname}`).toBe(`${WEB}/login/oauth/authorize`);
    expect(to.searchParams.get("client_id")).toBe("Iv1.test");
    expect(to.searchParams.get("redirect_uri")).toBe("https://sift.test/auth/callback");
    expect(to.searchParams.get("code_challenge_method")).toBe("S256");
    expect(to.searchParams.get("state")?.length).toBeGreaterThan(20);
    const state = cookies(response).get("__Host-sift-sign-in") ?? "";
    expect(state).toMatch(/HttpOnly/i);
    expect(state).toMatch(/Secure/i);

    // The same code, but without this browser's state cookie: refused.
    const back = new URL(fake.agree(response.headers.get("location") ?? "", "alice"));
    const forged = await fetch(`${base}${back.pathname}${back.search}`, { redirect: "manual" });
    expect(forged.status).toBe(400);
    expect(await forged.text()).toContain("could not be checked");
    expect(running.store.db.select().from(schema.sessions).all()).toHaveLength(0);
  });

  it("sets a session cookie that scripts cannot read, sent only over HTTPS and only to Sift", async () => {
    fake.person("alice", ACME);
    const { callback, cookie } = await signIn("alice");
    const line = cookies(callback).get("__Host-sift-session") ?? "";
    expect(line).toMatch(/HttpOnly/i);
    expect(line).toMatch(/Secure/i);
    expect(line).toMatch(/SameSite=Lax/i);
    expect(line).toMatch(/Path=\//i);
    expect(line).not.toMatch(/Domain=/i);
    const session = (await (await as(cookie)("/api/session")).json()) as SessionResponse;
    expect(session).toMatchObject({
      viewer: { login: "alice" },
      tokenSource: "sign-in",
      mode: "server",
      installations: [{ account: "acme", type: "Organization" }],
      installUrl: `${WEB}/apps/sift-test/installations/new`,
    });
  });

  it("does not say the App is installed nowhere when GitHub cannot list its installations", async () => {
    fake.person("alice", ACME);
    const { cookie } = await signIn("alice");
    // GitHub answers the list of installations with an error from now on.
    Object.defineProperty(fake.people.get("alice"), "installations", {
      get: () => {
        throw new Error("502 Bad Gateway");
      },
    });
    const session = (await (await as(cookie)("/api/session")).json()) as SessionResponse;
    expect(session).toMatchObject({ viewer: { login: "alice" }, mode: "server" });
    expect(session.installations).toBeNull();
  });

  it("stores the token encrypted, and only a hash of the cookie", async () => {
    fake.person("alice", ACME);
    const { cookie } = await signIn("alice");
    const [row] = running.store.db.select().from(schema.sessions).all();
    expect(row?.userLogin).toBe("alice");
    const token = [...fake.tokens.keys()].find((one) => one.startsWith("ghu_alice"));
    expect(token).toBeDefined();
    const secret = cookie.split("=")[1] ?? "";
    expect(row?.id).not.toBe(secret);
    // Nowhere in the database files in clear: not the token, its refresh token or the cookie.
    const dataDir = join(dir, "data");
    const files = readdirSync(dataDir).filter((name) => name.startsWith("sift.db"));
    const needles = [token ?? "", token?.replace("ghu_", "ghr_") ?? "", secret];
    for (const name of files) {
      const bytes = readFileSync(join(dataDir, name));
      for (const needle of needles) expect(bytes.includes(needle)).toBe(false);
    }
    // But it is there, under the key.
    const cipher = new Cipher(Buffer.alloc(32, 7));
    expect(cipher.decrypt(row?.accessToken ?? "", `${row?.id}:access`)).toBe(token);
  });

  it("lets in a login on the list without an organization", async () => {
    await running.close();
    await startShared(signInSettings({ allowedUsers: ["bob"], allowedOrgs: [] }));
    fake.person("bob", ACME);
    const { callback } = await signIn("bob");
    expect(callback.status).toBe(302);
  });

  it("turns away anyone else and keeps nothing about them", async () => {
    fake.person("mallory", [{ id: 5, account: "other-org", type: "Organization" }]);
    const { callback, cookie } = await signIn("mallory");
    expect(callback.status).toBe(403);
    const html = await callback.text();
    expect(html).toContain("not open to your account");
    expect(html).toContain("mallory");
    expect(cookie).toBe("");
    expect(running.store.db.select().from(schema.sessions).all()).toHaveLength(0);
    // The token went back to GitHub.
    expect(fake.revoked).toHaveLength(1);
    expect(fake.tokens.has(fake.revoked[0] ?? "")).toBe(false);
  });

  it("says when the App is installed nowhere the person can read", async () => {
    await running.close();
    await startShared(signInSettings({ allowedUsers: ["carol"] }));
    fake.person("carol", []);
    const { callback, cookie } = await signIn("carol");
    expect(callback.status).toBe(200);
    const html = await callback.text();
    expect(html).toContain("not installed");
    expect(html).toContain(`${WEB}/apps/sift-test/installations/new`);
    expect(cookie).not.toBe("");
  });

  it("ends the sessions of people the allow list no longer lets in", async () => {
    await running.close();
    await startShared(signInSettings({ allowedUsers: ["bob", "carol"], allowedOrgs: ["acme"] }));
    fake.person("alice", ACME);
    fake.person("bob", []);
    fake.person("carol", []);
    const alice = (await signIn("alice")).cookie;
    const bob = (await signIn("bob")).cookie;
    const carol = (await signIn("carol")).cookie;
    // Sift starts again with bob and the organization taken off the list.
    await running.close();
    await startShared(signInSettings({ allowedUsers: ["carol"], allowedOrgs: ["other-org"] }));
    expect((await as(alice)("/api/inbox")).status).toBe(401);
    expect((await as(bob)("/")).status).toBe(401);
    expect((await as(carol)("/api/inbox")).status).toBe(200);
    const left = running.store.db.select().from(schema.sessions).all();
    expect(left.map((row) => row.userLogin)).toEqual(["carol"]);
    expect(fake.revoked).toHaveLength(2);
  });

  it("replaces the browser's session when the person signs in again", async () => {
    fake.person("alice", ACME);
    const first = await signIn("alice");
    const second = await signIn("alice", "/", first.cookie);
    expect(second.cookie).not.toBe("");
    const rows = running.store.db.select().from(schema.sessions).all();
    expect(rows.map((row) => row.id)).toEqual([hashSecret(second.cookie.split("=")[1] ?? "")]);
    expect(fake.revoked).toHaveLength(1);
    expect((await as(first.cookie)("/api/inbox")).status).toBe(401);
    expect((await as(second.cookie)("/api/inbox")).status).toBe(200);
  });

  it("signs out: the session ends and its token is revoked", async () => {
    fake.person("alice", ACME);
    const { cookie } = await signIn("alice");
    // Not from a page of another website.
    const forged = await fetch(`${base}/auth/sign-out`, {
      method: "POST",
      headers: { cookie, "sec-fetch-site": "cross-site" },
    });
    expect(forged.status).toBe(403);
    const out = await as(cookie)("/auth/sign-out", { method: "POST" });
    expect(out.status).toBe(200);
    expect(cookies(out).get("__Host-sift-session")).toMatch(/Max-Age=0/i);
    expect(running.store.db.select().from(schema.sessions).all()).toHaveLength(0);
    expect(fake.revoked).toHaveLength(1);
    expect((await as(cookie)("/api/inbox")).status).toBe(401);
  });
});

describe("the token", () => {
  beforeEach(async () => {
    await startShared();
  });

  it("is renewed when GitHub no longer takes it, and stored before it is used", async () => {
    fake.person("alice", ACME);
    const { cookie } = await signIn("alice");
    fake.expire("alice");
    // Asking whether alice may read the repository asks GitHub.
    const response = await as(cookie)(`${PULL}/triage`);
    expect(response.status).toBe(404);
    expect(((await response.json()) as { error: string }).error).toContain("has not read");
    expect(fake.refreshes).toBe(1);
    const [row] = running.store.db.select().from(schema.sessions).all();
    const cipher = new Cipher(Buffer.alloc(32, 7));
    const stored = cipher.decrypt(row?.accessToken ?? "", `${row?.id}:access`);
    expect(fake.tokens.get(stored)?.expiresAt).toBeGreaterThan(Date.now());
  });

  it("is renewed once when several requests find it expired at the same time", async () => {
    fake.person("alice", ACME);
    const { cookie } = await signIn("alice");
    fake.expire("alice");
    const { promise, resolve: release } = Promise.withResolvers<undefined>();
    fake.holdRefresh = promise;
    const all = Promise.all(
      Array.from({ length: 4 }, () => as(cookie)(`/api/repos/acme/shop/pulls/88/triage`)),
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    release(undefined);
    const responses = await all;
    // 404: Sift has not read the pull request yet. Not 401: everyone got the renewed token.
    for (const response of responses) expect(response.status).toBe(404);
    expect(fake.refreshes).toBe(1);
  });

  it("ends the session when it cannot be renewed", async () => {
    fake.person("alice", ACME);
    const { cookie } = await signIn("alice");
    fake.expire("alice");
    fake.refreshTokens.clear();
    const response = await as(cookie)(`${PULL}/triage`);
    expect(response.status).toBe(401);
    expect(((await response.json()) as { code: string }).code).toBe("signed-out");
    expect(running.store.db.select().from(schema.sessions).all()).toHaveLength(0);
    expect((await as(cookie)("/")).status).toBe(401);
  });

  /**
   * Alice signs in on two browsers; the second was used last. Its tokens stop
   * working at GitHub, which `kill` decides how. Returns the first browser's cookie.
   */
  async function twoBrowsers(kill: (second: string) => void) {
    fake.person("alice", ACME);
    const first = await signIn("alice");
    const second = await signIn("alice");
    const db = running.store.db;
    const idOf = (cookie: string) => hashSecret(cookie.split("=")[1] ?? "");
    const now = Date.now();
    // Used recently enough that a request does not record its use again.
    db.update(schema.sessions)
      .set({ lastUsedAt: new Date(now - 30_000) })
      .where(eq(schema.sessions.id, idOf(first.cookie)))
      .run();
    db.update(schema.sessions)
      .set({ lastUsedAt: new Date(now) })
      .where(eq(schema.sessions.id, idOf(second.cookie)))
      .run();
    kill(idOf(second.cookie));
    return { cookie: first.cookie, secondId: idOf(second.cookie) };
  }

  /** The access token GitHub gave alice last, and its refresh token. */
  function lastPair() {
    const access = [...fake.tokens.keys()].filter((one) => one.startsWith("ghu_alice_")).at(-1);
    const refresh = [...fake.refreshTokens].find(([, of]) => of === access)?.[0];
    return { access: access ?? "", refresh: refresh ?? "" };
  }

  it("uses the person's other session when the one used last is refused and cannot be renewed", async () => {
    const { cookie, secondId } = await twoBrowsers(() => {
      const { access, refresh } = lastPair();
      fake.tokens.delete(access);
      fake.refreshTokens.delete(refresh);
    });
    const response = await as(cookie)(`${PULL}/triage`);
    expect(response.status).toBe(404);
    const left = running.store.db.select().from(schema.sessions).all();
    expect(left.map((row) => row.id)).not.toContain(secondId);
    expect(left).toHaveLength(1);
  });

  it("uses the person's other session when the one used last is about to expire and cannot be renewed", async () => {
    const { cookie, secondId } = await twoBrowsers((id) => {
      fake.refreshTokens.delete(lastPair().refresh);
      running.store.db
        .update(schema.sessions)
        .set({ accessExpiresAt: new Date(Date.now() + 60_000) })
        .where(eq(schema.sessions.id, id))
        .run();
    });
    const response = await as(cookie)(`${PULL}/triage`);
    expect(response.status).toBe(404);
    const left = running.store.db.select().from(schema.sessions).all();
    expect(left.map((row) => row.id)).not.toContain(secondId);
  });
});

describe("two people", () => {
  let alice: ReturnType<typeof as>;
  let bob: ReturnType<typeof as>;

  beforeEach(async () => {
    await startShared(signInSettings({ allowedUsers: ["bob"], allowedOrgs: ["acme"] }));
    const a = fake.person("alice", ACME);
    a.pulls = [snapshot(88, { headSha: HEAD }), snapshot(89)];
    a.involved = { authored: ["PR_88"], reviewRequested: ["PR_89"], assigned: [], reviewed: [] };
    const b = fake.person("bob", []);
    // Bob's token reads none of acme's repositories.
    b.repos = new Map([["bob/notes", { nodeId: "R_notes", owner: "bob", name: "notes" }]]);
    b.pulls = [
      snapshot(3, {
        nodeId: "PR_notes_3",
        repo: { nodeId: "R_notes", owner: "bob", name: "notes" },
        url: "https://github.com/bob/notes/pull/3",
      }),
    ];
    b.involved = { authored: ["PR_notes_3"], reviewRequested: [], assigned: [], reviewed: [] };
    alice = as((await signIn("alice")).cookie);
    bob = as((await signIn("bob")).cookie);
  });

  async function inbox(who: typeof alice): Promise<InboxResponse> {
    const synced = await who("/api/inbox/sync", { method: "POST" });
    expect(synced.status).toBe(200);
    return (await synced.json()) as InboxResponse;
  }

  it("each sees their own inbox and their own views", async () => {
    const a = await inbox(alice);
    const b = await inbox(bob);
    expect(a.viewer.login).toBe("alice");
    expect(a.rows.map((row) => `${row.repo.name}#${row.number}`).sort()).toEqual([
      "shop#88",
      "shop#89",
    ]);
    expect(b.viewer.login).toBe("bob");
    expect(b.rows.map((row) => `${row.repo.name}#${row.number}`)).toEqual(["notes#3"]);

    const filters = {
      search: "",
      hiddenRepos: [],
      authors: [],
      excludedAuthors: [],
      labels: [],
      reviews: [],
      assignees: [],
      hideDrafts: false,
      sort: "updated-desc",
      group: "none",
    };
    expect(
      (await alice("/api/views", { method: "POST", body: { name: "Mine", filters } })).status,
    ).toBe(200);
    const aliceViews = (await (await alice("/api/inbox/preferences")).json()) as {
      views: unknown[];
    };
    const bobViews = (await (await bob("/api/inbox/preferences")).json()) as { views: unknown[] };
    expect(aliceViews.views).toHaveLength(1);
    expect(bobViews.views).toHaveLength(0);
  });

  it("each keeps their own added repositories", async () => {
    expect((await alice("/api/repos/acme/shop/tracked", { method: "PUT" })).status).toBe(200);
    const a = await inbox(alice);
    const b = await inbox(bob);
    expect(a.repos.find((repo) => repo.name === "shop")?.tracked).toBe(true);
    expect(b.repos.find((repo) => repo.name === "shop")).toBeUndefined();
    expect(running.store.db.select().from(schema.trackedRepos).all()).toEqual([
      expect.objectContaining({ userLogin: "alice" }),
    ]);
  });

  it("each answers decisions for themselves", async () => {
    const triageId = storeTriage();
    const answer = await alice(`${PULL}/triage/${triageId}/decisions/d1`, {
      method: "PUT",
      body: { role: "reviewer", answer: "agree" },
    });
    expect(answer.status).toBe(200);
    const rows = running.store.db.select().from(schema.decisionResponses).all();
    expect(rows.map((row) => row.userLogin)).toEqual(["alice"]);
  });

  it("gets 'not found' for a repository they cannot read: its pull request, triage, diff and run, also right after the other loaded them", async () => {
    storeTriage();
    // Alice loads everything, so caches and the database hold it.
    expect((await alice(PULL)).status).toBe(200);
    expect((await alice(`${PULL}?diff=triaged`)).status).toBe(200);
    expect((await alice(`${PULL}/triage`)).status).toBe(200);

    for (const path of [
      PULL,
      `${PULL}?fresh=1`,
      `${PULL}/triage`,
      `/api/repos/acme/shop/commits/${"a".repeat(40)}/file?path=x`,
      "/api/repos/acme/shop/tracked",
    ]) {
      const response = await bob(path);
      expect(response.status, path).toBe(404);
      const body = (await response.json()) as { code: string; error: string };
      expect(body.code).toBe("github-not-found");
      expect(body.error).not.toContain("shop");
    }
    for (const [method, path, body] of [
      ["POST", `${PULL}/triage`, undefined],
      ["DELETE", `${PULL}/triage`, undefined],
      ["PUT", `${PULL}/triage/1/decisions/d1`, { role: "reviewer", answer: "agree" }],
      ["PUT", `${PULL}/files/viewed`, { path: "x", viewed: true }],
      ["POST", `${PULL}/comments`, { body: "hi" }],
    ] as const) {
      expect((await bob(path, { method, body })).status, `${method} ${path}`).toBe(404);
    }
  });

  it("sees runs of repositories they cannot read only as another run", async () => {
    const db = running.store.db;
    const pr = saveSnapshot(db, snapshot(88, { headSha: HEAD }), new Date());
    db.insert(schema.triageRuns)
      .values({
        pullRequestId: pr.id,
        headSha: HEAD,
        status: "running",
        requestedBy: "alice",
        provider: "claude",
        error: null,
        notes: ["A note that names shop."],
      })
      .run();
    const forAlice = (await (await alice("/api/triage/queue")).json()) as TriageQueueResponse;
    const forBob = (await (await bob("/api/triage/queue")).json()) as TriageQueueResponse;
    expect(forAlice.runs[0]).toMatchObject({ repo: { owner: "acme", name: "shop" }, number: 88 });
    expect(forBob.runs).toHaveLength(1);
    expect(forBob.runs[0]).toMatchObject({ repo: null, number: null, title: null });
    expect(JSON.stringify(forBob)).not.toContain("shop");
    expect(JSON.stringify(forBob)).not.toContain(HEAD);
  });

  it("offers Resolve on GitHub only", async () => {
    const response = await alice(`${PULL}/threads/T1/resolved`, {
      method: "PUT",
      body: { resolved: true },
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: string }).error).toContain("on GitHub");
  });
});

describe("personal settings", () => {
  it("lets each person turn automatic triage off for themselves when the deployment has it on", async () => {
    await startShared(signInSettings(), true);
    fake.person("alice", ACME);
    fake.person("dana", ACME);
    const alice = as((await signIn("alice")).cookie);
    const dana = as((await signIn("dana")).cookie);
    const read = async (who: typeof alice) =>
      ((await (await who("/api/settings")).json()) as SettingsResponse).personal;
    expect(await read(alice)).toEqual({ autoTriage: true });
    expect(
      (await alice("/api/settings/personal", { method: "PUT", body: { autoTriage: false } }))
        .status,
    ).toBe(204);
    expect(await read(alice)).toEqual({ autoTriage: false });
    expect(await read(dana)).toEqual({ autoTriage: true });
    const settings = (await (await alice("/api/settings")).json()) as SettingsResponse;
    expect(settings.configFile).toBeNull();
    expect(JSON.stringify(settings)).not.toContain(dir);
  });

  it("has nothing to turn on when the deployment does not triage automatically", async () => {
    await startShared();
    fake.person("alice", ACME);
    const alice = as((await signIn("alice")).cookie);
    expect(((await (await alice("/api/settings")).json()) as SettingsResponse).personal).toEqual({
      autoTriage: null,
    });
    expect(
      (await alice("/api/settings/personal", { method: "PUT", body: { autoTriage: true } })).status,
    ).toBe(409);
  });
});

describe("one person's Sift", () => {
  it("stores no token", async () => {
    const local = fakeAccess();
    local.setToken("ghp_a_token_only_gh_holds");
    running = await start({
      dataDir: join(dir, "local"),
      port: 0,
      webDir: join(dir, "web"),
      access: local.access,
      triage: {
        providers: () =>
          fakeProvider({
            rounds: [],
            check: { ok: false, failure: { kind: "not-installed", message: "Not here." } },
          }),
      },
    });
    base = `http://127.0.0.1:${running.port}`;
    local.github.pulls = [snapshot(88)];
    local.github.involved.authored = ["PR_88"];
    const response = await fetch(`${base}/api/inbox/sync`, {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin" },
    });
    expect(response.status).toBe(200);
    expect((await fetch(`${base}/api/repos/acme/shop/pulls/88`)).status).toBe(200);
    const session = (await (await fetch(`${base}/api/session`)).json()) as SessionResponse;
    expect(session).toMatchObject({ mode: "local", installations: null, tokenSource: "gh" });
    expect(running.store.db.select().from(schema.sessions).all()).toHaveLength(0);
    for (const name of readdirSync(join(dir, "local"))) {
      if (!name.startsWith("sift.db")) continue;
      expect(readFileSync(join(dir, "local", name)).includes("ghp_a_token_only_gh_holds")).toBe(
        false,
      );
    }
  });
});
