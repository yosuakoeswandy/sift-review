// A shared Sift for the end-to-end tests of signing in: the sample pull
// requests behind sign-in, with a stand-in for GitHub's sign-in page on a
// second port. No App, no token, no network.
//
//   node apps/cli/test/e2e-shared-server.ts --port 7443
//
// The stand-in sign-in page (port + 100) offers two accounts: dnovak, who may
// sign in and sees the sample, and mallory, who is not on the list.

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { fakeProvider } from "@sift/agent";
import { GitHubError, type GitHubClient } from "@sift/github";
import { GitHubApp } from "../src/auth/github-app.ts";
import { defaultConfig } from "../src/config.ts";
import { createSampleClient } from "../src/sample-github.ts";
import { seedSample } from "../src/sample.ts";
import { start } from "../src/start.ts";
import { API, FakeApp, signInSettings, WEB } from "./fake-app.ts";

const { values } = parseArgs({ options: { port: { type: "string", default: "7443" } } });
const port = Number(values.port);
const github = `http://localhost:${port + 100}`;

const fake = new FakeApp();
fake.person("dnovak", [{ id: 99, account: "acme", type: "Organization" }]);
fake.person("mallory", []);
const settings = signInSettings({ allowedUsers: ["dnovak"], allowedOrgs: [] });
const app = new GitHubApp(settings.app, {
  // The stand-in answers for github.test; this page stands on localhost.
  fetch: (input, init) => fake.fetch(String(input).replace(github, WEB), init),
  webUrl: github,
  apiUrl: API,
});

const sample = createSampleClient();
const createClient = (token: string): GitHubClient =>
  new Proxy({} as GitHubClient, {
    get:
      (_target, method: keyof GitHubClient) =>
      (...args: unknown[]) => {
        const live = fake.tokens.get(token);
        if (!live || live.expiresAt <= Date.now()) {
          return Promise.reject(new GitHubError("auth", "GitHub does not accept the token."));
        }
        return (sample[method] as (...a: unknown[]) => Promise<unknown>)(...args);
      },
  });

const dir = realpathSync(mkdtempSync(join(tmpdir(), "sift-e2e-shared-")));
mkdirSync(join(dir, "data"));

const running = await start({
  dataDir: join(dir, "data"),
  port,
  settings: { config: defaultConfig(), origin: { source: "environment" } },
  publicUrl: new URL(`http://localhost:${port}`),
  signIn: { settings, app, createClient },
  prepare: (store) => seedSample(store.db),
  triage: {
    providers: () =>
      fakeProvider({
        rounds: [],
        check: { ok: false, failure: { kind: "not-installed", message: "No runs here." } },
      }),
  },
});

// GitHub's page where the person agrees to sign in.
const page = createServer((req, res) => {
  const url = new URL(req.url ?? "/", github);
  if (url.pathname !== "/login/oauth/authorize") {
    res.writeHead(404).end();
    return;
  }
  const link = (login: string) =>
    `<p><a href="${fake.agree(url.toString(), login)}">Continue as ${login}</a></p>`;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(
    `<!doctype html><title>Stand-in for GitHub</title><h1>Sign in to Sift</h1>${link("dnovak")}${link("mallory")}`,
  );
});
page.listen(port + 100, "127.0.0.1");

console.warn(`Shared Sift with a stand-in GitHub at ${running.url}; data in ${dir}`);

const stop = () => {
  page.close();
  void running.close().finally(() => {
    rmSync(dir, { recursive: true, force: true });
    process.exit(0);
  });
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
