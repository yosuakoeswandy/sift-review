// `sift serve`: Sift as a server that a team signs in to with GitHub,
// configured only by its environment. People sign in through Sift's GitHub
// App and act with their own token; runs are paid for by the deployment. No
// browser is opened and no config.json is read or written.

import { parseArgs } from "node:util";
import {
  CLAUDE_API_DEFAULT_MODEL,
  CLAUDE_DEFAULT_MODEL,
  claudeApiProvider,
  claudeProvider,
  COPILOT_DEFAULT_MODEL,
  copilotProvider,
  landlockBoundary,
  noBoundary,
  type AgentProvider,
  type Boundary,
} from "@sift/agent";
import { GitHubError } from "@sift/github";
import type { ClientFactory } from "./auth/access.ts";
import type { GitHubApp } from "./auth/github-app.ts";
import {
  ConfigError,
  isWildcardAddress,
  SERVER_VARIABLES,
  serverSettingsFromEnv,
  type ServerSettings,
} from "./config.ts";
import { jsonLines, type Logger } from "./log.ts";
import { APP_DIR } from "./paths.ts";
import { startSample } from "./sample.ts";
import { start, StartError, VERSION, type Running } from "./start.ts";
import type { QueueOptions } from "./triage/queue.ts";

const HELP = `sift serve ${VERSION}: Sift as a server, configured by its environment.

Usage: sift serve [--sample]

Starts the server without opening a browser and without reading or writing
config.json. Every setting comes from an environment variable. People sign in
with GitHub through Sift's GitHub App and act with their own token; only the
people listed in SIFT_ALLOWED_USERS or SIFT_ALLOWED_ORGS get in. Put it behind
HTTPS and set SIFT_PUBLIC_URL to the address people open.
It writes one JSON line per event to standard output.

Options:
  --sample      Serve the made-up sample pull requests: no GitHub, no sign-in and no
                key needed. Data goes to a temporary folder
  -h, --help    Print this help

Environment:
${SERVER_VARIABLES.map((v) => `  ${v.name.padEnd(36)}${v.about}. ${v.value === "required" ? "Required" : `Default: ${v.value}`}`).join("\n")}
`;

export interface ServeOptions {
  env?: Record<string, string | undefined>;
  log?: Logger;
  /** Replaces the agent provider, for tests. */
  provider?: (settings: ServerSettings) => AgentProvider;
  /** Replaces the boundary around a run that the settings name, for tests. */
  boundary?: Boundary;
  /** Replaces Sift's GitHub App, for tests. */
  app?: GitHubApp;
  /** Replaces the GitHub client of a token, for tests. */
  createClient?: ClientFactory;
  webDir?: string;
  /** Replaces where runs fetch from, for tests. */
  triage?: Pick<QueueOptions, "remote" | "skillDir">;
}

/** Start the server from the environment. @throws ConfigError, StartError */
export async function serve(sample: boolean, options: ServeOptions = {}): Promise<Running> {
  const env = options.env ?? process.env;
  const log = options.log ?? jsonLines();
  const settings = serverSettingsFromEnv(env, { sample });
  const copilot = settings.config.agent.provider === "copilot";
  // The Anthropic API called from inside Sift: no agent tool is started.
  const viaApi = settings.config.agent.provider === "claude-api";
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
  let boundaryState: { name: string; detail: string | null } | null = null;
  if (sample) {
    running = await startSample(common);
  } else {
    const signIn = settings.signIn;
    if (!signIn) throw new ConfigError("Sign-in is not configured.");
    // Runs of a shared Sift that start an agent tool stay inside a boundary of
    // the operating system. A host that cannot set it up is refused here,
    // before anything is served. Without an agent tool there is no process to
    // surround, and what the model can do is what Sift's own functions do.
    const boundary = viaApi
      ? noBoundary
      : (options.boundary ?? (settings.boundary === "none" ? noBoundary : landlockBoundary()));
    const bounded = await boundary.check();
    if (!bounded.ok) {
      throw new StartError(
        `${bounded.message}\nTo try Sift on this machine without the boundary, set SIFT_RUN_BOUNDARY=none; that is accepted only with a loopback SIFT_PUBLIC_URL.`,
      );
    }
    boundaryState = { name: viaApi ? "no-tool" : boundary.name, detail: bounded.detail };
    // The Copilot CLI's commands load Sift's validator, so it reads Sift's own code.
    const copilotBounds = { boundary, boundaryReadDirs: [APP_DIR] };
    const agent =
      options.provider?.(settings) ??
      (copilot
        ? copilotProvider({
            githubToken: () => Promise.reject(new Error("No repository.")),
            ...copilotBounds,
          })
        : viaApi
          ? claudeApiProvider({ credential: { kind: "api-key", key: settings.apiKey ?? "" } })
          : claudeProvider({
              credential: { kind: "api-key", key: settings.apiKey ?? "" },
              boundary,
            }));
    running = await start({
      ...common,
      dataDir: settings.dataDir,
      signIn: {
        settings: signIn,
        ...(options.app ? { app: options.app } : {}),
        ...(options.createClient ? { createClient: options.createClient } : {}),
        // Copilot is billed to the organization of the repository, through the App.
        ...(copilot && !options.provider
          ? {
              providerFor: (_name, repo, app) =>
                copilotProvider({
                  githubToken: () =>
                    app.installationToken(repo.owner, repo.name, {
                      permissions: { organization_copilot_requests: "read" },
                      organizationOnly: true,
                    }),
                  ...copilotBounds,
                }),
            }
          : {}),
      },
      triage: { ...options.triage, providers: () => agent, limits: settings.limits },
    });
  }

  log("sift.started", {
    version: VERSION,
    url: running.url,
    listen: `${settings.listenAddress}:${running.port}`,
    sample,
    data: running.paths.dataDir,
    provider: sample ? null : running.config.agent.provider,
    model: sample
      ? null
      : (running.config.agent.model ??
        (copilot
          ? COPILOT_DEFAULT_MODEL
          : viaApi
            ? CLAUDE_API_DEFAULT_MODEL
            : CLAUDE_DEFAULT_MODEL)),
    credential: sample ? null : copilot ? "organization" : "api-key",
    signIn: !sample,
    boundary: boundaryState?.name ?? null,
    boundaryDetail: boundaryState?.detail ?? null,
    limitRunsPerDay: sample ? null : settings.limits.runsPerDay,
    limitRunsPerPersonPerDay: sample ? null : settings.limits.runsPerPersonPerDay,
    limitUsdPerDay: sample ? null : settings.limits.usdPerDay,
  });
  if (boundaryState?.name === "none") {
    log("sift.warning", {
      message:
        "SIFT_RUN_BOUNDARY is none: the agent tool runs with Sift's own rights, and only its own rules and Sift's checks keep a run in its folders. Do not let other people reach this Sift.",
    });
  }
  if ((sample || boundaryState?.name === "none") && isWildcardAddress(settings.listenAddress)) {
    log("sift.warning", {
      message: `Sift listens on every address of the container. Publish its port on the host's loopback address only, such as -p 127.0.0.1:${running.port}:${running.port}.`,
    });
  }
  if (running.shared) {
    // Check the agent and the App once at start: the log says, and the settings page shows it.
    void running.triage.check(true).catch(() => undefined);
    void checkApp(running.shared.signIn.app, log);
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

/** Say whether GitHub takes the App's key, or why not. */
async function checkApp(app: GitHubApp, log: Logger): Promise<void> {
  try {
    log("github.checked", { ok: true, app: await app.slug() });
  } catch (error) {
    log("github.checked", {
      ok: false,
      error:
        error instanceof GitHubError
          ? `GitHub did not take the App's id and private key: ${error.message}`
          : "Sift could not check the App.",
    });
  }
}
