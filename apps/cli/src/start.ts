import type { AddressInfo } from "node:net";
import { mkdirSync } from "node:fs";
import { serve } from "@hono/node-server";
import pkg from "../package.json" with { type: "json" };
import type { AgentProvider, ProviderName } from "@sift/agent";
import {
  appClient,
  InstallationAccess,
  PersonAccess,
  RunAccess,
  type ClientFactory,
} from "./auth/access.ts";
import { GitHubApp, type Installation } from "./auth/github-app.ts";
import { Cipher } from "./auth/secrets.ts";
import { SessionStore } from "./auth/sessions.ts";
import { loadConfig, type Config, type SettingsOrigin, type SignInSettings } from "./config.ts";
import { openStore, type Store } from "./db/open.ts";
import { TokenAccess, type GitHubAccess } from "./github-access.ts";
import { startPolling } from "./inbox.ts";
import { silent, type Logger } from "./log.ts";
import { dataPaths, WEB_DIST_DIR, type DataPaths } from "./paths.ts";
import { onePerson, People, type Person } from "./people.ts";
import { personalAutoTriage } from "./preferences.ts";
import { createApp, type SharedApp } from "./server.ts";
import { TriageQueue, type QueueOptions } from "./triage/queue.ts";

export const VERSION: string = pkg.version;

export interface StartOptions {
  dataDir: string;
  /** Overrides the port in the settings. 0 lets the system pick a free port. */
  port?: number;
  /** Folder of the built web app; defaults to apps/web/dist. */
  webDir?: string;
  /** Where GitHub data comes from; defaults to the person's own token. Unused with `signIn`. */
  access?: GitHubAccess;
  /**
   * Makes a shared Sift that people sign in to with Sift's GitHub App, each
   * with their own token. `access` is then unused.
   */
  signIn?: SignInOptions;
  /** Refresh the inbox from GitHub now and every few minutes. Off by default. */
  poll?: boolean;
  /** Tell the web app that the data is made up. `access` is then a stand-in. */
  sample?: boolean;
  /** Called with the open database before anything is served. */
  prepare?: (store: Store) => void;
  /** Replaces how triage runs reach the agent and git, for tests. */
  triage?: Pick<QueueOptions, "providers" | "remote" | "tools" | "skillDir">;
  /**
   * Settings already read, from the environment (`sift serve`). Without
   * them, Sift reads config.json in the data directory, creating it.
   */
  settings?: { config: Config; origin: SettingsOrigin };
  /** The address to listen on. Loopback by default. */
  hostname?: string;
  /**
   * The address people open, when it is not localhost. Sift then also
   * answers requests addressed to its host.
   */
  publicUrl?: URL;
  /** Where to write what Sift does. Nowhere by default. */
  log?: Logger;
}

export interface SignInOptions {
  settings: SignInSettings;
  /** Replaces the App, for tests. */
  app?: GitHubApp;
  /** Replaces the GitHub client of a token, for tests. */
  createClient?: ClientFactory;
  /** The agent of a run's repository, such as Copilot billed to its organization. */
  providerFor?: (
    name: ProviderName,
    repo: { owner: string; name: string },
    app: GitHubApp,
  ) => AgentProvider;
}

/** How long the installations a person can see are reused. */
const INSTALLATIONS_MS = 5 * 60_000;

/** Why sample mode starts no triage run. */
export const SAMPLE_NO_TRIAGE =
  "This is sample data: the pull requests are made up, so Sift runs no triage.";

export interface Running {
  /** The address to open in a browser. */
  url: string;
  port: number;
  paths: DataPaths;
  config: Config;
  /** True when this run created the config file. */
  firstRun: boolean;
  store: Store;
  /** The one person of one person's Sift; null on a shared one. */
  person: Person | null;
  /** The people of a shared Sift; null on one person's. */
  shared: SharedApp | null;
  triage: TriageQueue;
  close(): Promise<void>;
}

export class StartError extends Error {
  override name = "StartError";
}

/**
 * Start Sift: read the settings (creating defaults on first run), open the
 * database and apply migrations, and serve the API and the web app on
 * localhost. Does not open a browser and does not print anything.
 */
export async function start(options: StartOptions): Promise<Running> {
  const paths = dataPaths(options.dataDir);
  let config: Config;
  let created = false;
  let origin: SettingsOrigin;
  if (options.settings) {
    ({ config, origin } = options.settings);
    // The data directory holds private repository data: readable by its owner only.
    mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });
  } else {
    ({ config, created } = loadConfig(paths));
    origin = { source: "file", configFile: paths.configFile };
  }
  const log = options.log ?? silent;
  const store = openStore(paths.databaseFile);
  try {
    options.prepare?.(store);
  } catch (error) {
    store.close();
    throw error;
  }
  const disabled = options.sample ? SAMPLE_NO_TRIAGE : null;
  let triage: TriageQueue;
  let person: Person | null = null;
  let shared: SharedApp | null = null;
  const signIn = options.signIn;
  if (signIn) {
    const githubApp = signIn.app ?? new GitHubApp(signIn.settings.app);
    const sessions = new SessionStore(store, new Cipher(signIn.settings.encryptionKey), githubApp);
    const createClient = signIn.createClient ?? appClient;
    const providerFor = signIn.providerFor;
    triage = new TriageQueue({
      ...options.triage,
      store,
      paths,
      config,
      // As the person who asked, while they are signed in; automatic runs as the App.
      accessFor: (run) => {
        const asApp = new InstallationAccess(githubApp, run.owner, run.name, createClient);
        if (run.trigger === "automatic") return asApp;
        return new RunAccess(new PersonAccess(run.requestedBy, sessions, createClient), asApp);
      },
      ...(providerFor ? { providerFor: (name, repo) => providerFor(name, repo, githubApp) } : {}),
      autoTriageFor: (login) => config.triage.auto && personalAutoTriage(store.db, login) !== false,
      origin,
      log,
      disabled,
    });
    const people = new People(
      { store, triage, log },
      (login) => new PersonAccess(login, sessions, createClient),
    );
    const seen = new Map<string, { at: number; list: Promise<Installation[]> }>();
    shared = {
      people,
      sessions,
      signIn: {
        app: githubApp,
        sessions,
        settings: signIn.settings,
        publicUrl: options.publicUrl ?? new URL("http://localhost"),
        log,
      },
      installations: async (one) => {
        const { viewer } = await one.access.session();
        const key = viewer.login.toLowerCase();
        const cached = seen.get(key);
        if (cached && Date.now() - cached.at < INSTALLATIONS_MS) return cached.list;
        const list = one.access.token().then((token) => githubApp.userInstallations(token));
        seen.set(key, { at: Date.now(), list });
        list.catch(() => seen.delete(key));
        return list;
      },
      installUrl: () => githubApp.installUrl(),
      autoTriage: config.triage.auto,
    };
  } else {
    const access = options.access ?? new TokenAccess();
    triage = new TriageQueue({
      ...options.triage,
      store,
      paths,
      config,
      access,
      origin,
      log,
      disabled,
    });
    person = onePerson(access, { store, triage, log });
  }
  const app = createApp({
    version: VERSION,
    store,
    webDir: options.webDir ?? WEB_DIST_DIR,
    person,
    shared,
    triage,
    sample: options.sample,
    publicUrl: options.publicUrl,
    log,
  });
  const wanted = options.port ?? config.port;
  const hostname = options.hostname ?? "127.0.0.1";

  try {
    const { server, port } = await new Promise<{
      server: ReturnType<typeof serve>;
      port: number;
    }>((resolve, reject) => {
      // The loopback address by default: nothing else on the network can reach Sift.
      const server = serve({ fetch: app.fetch, port: wanted, hostname }, (info: AddressInfo) =>
        resolve({ server, port: info.port }),
      );
      server.once("error", (error: NodeJS.ErrnoException) => {
        reject(
          error.code === "EADDRINUSE"
            ? new StartError(
                `Port ${wanted} is already in use. Sift may already be running; ` +
                  (options.settings
                    ? "otherwise pick another port with SIFT_PORT."
                    : "otherwise pick another port with --port."),
              )
            : error,
        );
      });
    });

    triage.start();
    const intervalMs = config.sync.intervalMinutes * 60_000;
    let stopPolling: (() => void) | undefined;
    if (shared) {
      const { people, sessions } = shared;
      sessions.prune();
      // Only the people who used Sift lately, each with their own token.
      const timer = setInterval(() => {
        sessions.prune();
        if (options.poll) people.refresh();
      }, intervalMs);
      stopPolling = () => clearInterval(timer);
    } else if (options.poll && person) {
      stopPolling = startPolling(person.inbox, intervalMs);
    }

    return {
      url: options.publicUrl ? options.publicUrl.origin : `http://localhost:${port}`,
      port,
      paths,
      config,
      firstRun: created,
      store,
      person,
      shared,
      triage,
      close: async () => {
        stopPolling?.();
        person?.inbox.close();
        shared?.people.close();
        // Stops a running agent before the database closes under it.
        await triage.close();
        return new Promise<void>((resolve, reject) => {
          server.close((error) => {
            store.close();
            if (error) reject(error);
            else resolve();
          });
          // Do not wait for idle keep-alive connections of the browser.
          if ("closeAllConnections" in server) server.closeAllConnections();
        });
      },
    };
  } catch (error) {
    store.close();
    throw error;
  }
}
