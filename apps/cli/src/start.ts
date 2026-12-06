import type { AddressInfo } from "node:net";
import { mkdirSync } from "node:fs";
import { serve } from "@hono/node-server";
import pkg from "../package.json" with { type: "json" };
import { loadConfig, type Config, type SettingsOrigin } from "./config.ts";
import { openStore, type Store } from "./db/open.ts";
import { GitHubAccess } from "./github-access.ts";
import { Inbox, startPolling } from "./inbox.ts";
import { silent, type Logger } from "./log.ts";
import { dataPaths, WEB_DIST_DIR, type DataPaths } from "./paths.ts";
import { PullRequestDetails } from "./pull-request-detail.ts";
import { createApp } from "./server.ts";
import { TriageQueue, type QueueOptions } from "./triage/queue.ts";

export const VERSION: string = pkg.version;

export interface StartOptions {
  dataDir: string;
  /** Overrides the port in the settings. 0 lets the system pick a free port. */
  port?: number;
  /** Folder of the built web app; defaults to apps/web/dist. */
  webDir?: string;
  /** Where GitHub data comes from; defaults to the person's own token. */
  access?: GitHubAccess;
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
  access: GitHubAccess;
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
  const access = options.access ?? new GitHubAccess();
  const triage = new TriageQueue({
    ...options.triage,
    store,
    paths,
    config,
    access,
    origin,
    log,
    disabled: options.sample ? SAMPLE_NO_TRIAGE : null,
  });
  const inbox = new Inbox(store, access, Date.now, triage, log);
  const details = new PullRequestDetails(store, access, Date.now, triage);
  const app = createApp({
    version: VERSION,
    store,
    webDir: options.webDir ?? WEB_DIST_DIR,
    access,
    inbox,
    details,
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
    const stopPolling = options.poll
      ? startPolling(inbox, config.sync.intervalMinutes * 60_000)
      : undefined;

    return {
      url: options.publicUrl ? options.publicUrl.origin : `http://localhost:${port}`,
      port,
      paths,
      config,
      firstRun: created,
      store,
      access,
      triage,
      close: async () => {
        stopPolling?.();
        inbox.close();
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
