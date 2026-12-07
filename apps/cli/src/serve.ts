// `sift serve`: Sift as a server, configured only by its environment. One
// person's Sift, with the GitHub token and the agent's API key taken from the
// environment, no browser opened and no config.json read or written. It has
// no sign-in, so it refuses an address other machines could reach.

import { parseArgs } from "node:util";
import { CLAUDE_DEFAULT_MODEL, claudeProvider, type AgentProvider } from "@sift/agent";
import { GitHubError } from "@sift/github";
import {
  ConfigError,
  isWildcardAddress,
  SERVER_VARIABLES,
  serverSettingsFromEnv,
  type ServerSettings,
} from "./config.ts";
import { GitHubAccess } from "./github-access.ts";
import { jsonLines, type Logger } from "./log.ts";
import { startSample } from "./sample.ts";
import { start, StartError, VERSION, type Running } from "./start.ts";
import type { QueueOptions } from "./triage/queue.ts";

const HELP = `sift serve ${VERSION}: Sift as a server, configured by its environment.

Usage: sift serve [--sample]

Starts the server without opening a browser and without reading or writing
config.json. Every setting comes from an environment variable. There is no
sign-in: the server acts with GITHUB_TOKEN for whoever opens it, so it must
only be reachable from this machine (SIFT_PUBLIC_URL must be a loopback address).
It writes one JSON line per event to standard output.

Options:
  --sample      Serve the made-up sample pull requests: no GitHub, no token and no
                key needed. Data goes to a temporary folder
  -h, --help    Print this help

Environment:
${SERVER_VARIABLES.map((v) => `  ${v.name.padEnd(30)}${v.about}. ${v.value === "required" ? "Required" : `Default: ${v.value}`}`).join("\n")}
`;

export interface ServeOptions {
  env?: Record<string, string | undefined>;
  log?: Logger;
  /** Replaces the agent provider, for tests. */
  provider?: (settings: ServerSettings) => AgentProvider;
  /** Replaces how Sift reaches GitHub, for tests. */
  access?: GitHubAccess;
  webDir?: string;
  /** Replaces where runs fetch from, for tests. */
  triage?: Pick<QueueOptions, "remote" | "skillDir">;
}

/** Start the server from the environment. @throws ConfigError, StartError */
export async function serve(sample: boolean, options: ServeOptions = {}): Promise<Running> {
  const env = options.env ?? process.env;
  const log = options.log ?? jsonLines();
  const settings = serverSettingsFromEnv(env, { sample });
  const common = {
    port: settings.config.port,
    hostname: settings.listenAddress,
    publicUrl: settings.publicUrl,
    poll: settings.poll,
    log,
    settings: { config: settings.config, origin: { source: "environment" } as const },
    ...(options.webDir ? { webDir: options.webDir } : {}),
  };
  let running: Running;
  if (sample) {
    running = await startSample(common);
  } else {
    const token = settings.githubToken ?? "";
    const key = settings.apiKey ?? "";
    const agent =
      options.provider?.(settings) ?? claudeProvider({ credential: { kind: "api-key", key } });
    running = await start({
      ...common,
      dataDir: settings.dataDir,
      // Only the token of the environment: no `gh` on a server.
      access:
        options.access ??
        new GitHubAccess({ findToken: () => Promise.resolve({ token, source: "GITHUB_TOKEN" }) }),
      triage: { ...options.triage, providers: () => agent },
    });
  }

  log("sift.started", {
    version: VERSION,
    url: running.url,
    listen: `${settings.listenAddress}:${running.port}`,
    sample,
    data: running.paths.dataDir,
    provider: sample ? null : running.config.agent.provider,
    model: sample ? null : (running.config.agent.model ?? CLAUDE_DEFAULT_MODEL),
    credential: sample ? null : "api-key",
  });
  if (isWildcardAddress(settings.listenAddress)) {
    log("sift.warning", {
      message: `Sift listens on every address of the container. Publish its port on the host's loopback address only, such as -p 127.0.0.1:${running.port}:${running.port}: whoever reaches it acts with GITHUB_TOKEN.`,
    });
  }
  if (!sample) {
    // Check the key and the token once at start: the log says, and the settings page shows it.
    void running.triage.check(true).catch(() => undefined);
    void checkToken(running.access, log);
  }
  return running;
}

/** Run `sift serve`. Resolves once the server is listening; the process then stays up. */
export async function serveCommand(argv: string[]): Promise<number | null> {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        sample: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error("Run sift serve --help for the options.");
    return 2;
  }
  if (values.help) {
    console.log(HELP);
    return 0;
  }

  const log = jsonLines();
  let running: Running;
  try {
    running = await serve(values.sample, { log });
  } catch (error) {
    if (error instanceof ConfigError || error instanceof StartError) {
      console.error(error.message);
      return 1;
    }
    throw error;
  }

  const stop = (signal: string) => {
    log("sift.stopping", { signal });
    running.close().then(
      () => {
        log("sift.stopped");
        process.exit(0);
      },
      () => process.exit(1),
    );
  };
  process.once("SIGINT", () => stop("SIGINT"));
  process.once("SIGTERM", () => stop("SIGTERM"));
  return null;
}

/** Say whose token it is, or why it does not work. */
async function checkToken(access: GitHubAccess, log: Logger): Promise<void> {
  try {
    const session = await access.session();
    log("github.checked", { ok: true, login: session.viewer.login });
  } catch (error) {
    log("github.checked", {
      ok: false,
      error: error instanceof GitHubError ? error.message : "Sift could not check the token.",
    });
  }
}
