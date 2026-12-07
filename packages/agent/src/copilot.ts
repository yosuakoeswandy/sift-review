// GitHub Copilot CLI in programmatic mode. Written from GitHub's documentation of 2026-11-30 and has never run: nobody
// with a Copilot licence has tried it. Sift says so before every run.

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { noBoundary, runGrants, type Boundary } from "./boundary.ts";
import { capture, minimalEnv, parseLine, spawnLogged, stopFailure } from "./process.ts";
import type {
  AgentEvent,
  AgentProvider,
  AgentSession,
  CheckResult,
  RoundResult,
  SessionOptions,
} from "./types.ts";

/** A guess: the documentation names models with dots. Untested like the rest. */
export const COPILOT_DEFAULT_MODEL = "claude-haiku-5.5";

export interface CopilotOptions {
  command?: string;
  env?: NodeJS.ProcessEnv;
  /**
   * A token for each round, in place of the person's own login: on a shared
   * Sift, an installation token of its GitHub App on an organization, which
   * that organization's Copilot pays for. GitHub documents this for the
   * Copilot SDK, not for the CLI; nobody has tried it.
   */
  githubToken?: () => Promise<string>;
  /**
   * What surrounds each round's process; nothing by default. The tool reaches
   * GitHub itself, so a boundary keeps it to the run's folders and leaves its
   * network open.
   */
  boundary?: Boundary;
  /** Folders the tool's commands read besides the run's, such as Sift's own code, inside a boundary. */
  boundaryReadDirs?: string[];
}

/** Where the Copilot CLI finds its login and its host. */
const COPILOT_ENV = ["COPILOT_GITHUB_TOKEN", "COPILOT_HOME", "COPILOT_GH_HOST", "GH_HOST"];

export function copilotProvider(options: CopilotOptions = {}): AgentProvider {
  const command = options.command ?? "copilot";
  const boundary = options.boundary ?? noBoundary;
  const env = {
    ...minimalEnv(COPILOT_ENV, options.env ?? process.env),
    COPILOT_AUTO_UPDATE: "false",
  };

  return {
    name: "copilot",
    label: "GitHub Copilot CLI",
    tested: false,
    defaultModel: COPILOT_DEFAULT_MODEL,
    toolMode: "commands",
    credential: options.githubToken ? "organization" : "login",
    boundary,

    async check(): Promise<CheckResult> {
      const version = await capture(command, ["--version"], env);
      if (version.startError === "ENOENT") {
        return {
          ok: false,
          failure: {
            kind: "not-installed",
            message:
              "The GitHub Copilot CLI is not installed: Sift could not find the `copilot` command. Install it, sign in with `copilot login`, and try again.",
          },
        };
      }
      if (version.code !== 0) {
        return {
          ok: false,
          failure: {
            kind: "agent-error",
            message: "The GitHub Copilot CLI did not start. Run `copilot --version` to see why.",
            toolMessage: (version.stderr || version.stdout).trim() || undefined,
          },
        };
      }
      // There is no documented command that reports the sign-in.
      return { ok: true, version: version.stdout.trim(), account: null };
    },

    session(session: SessionOptions): AgentSession {
      const id = randomUUID();
      let round = 0;
      return {
        id,
        async send(prompt) {
          const logFile = join(session.logDir, `round-${round}.jsonl`);
          round++;
          const events: Record<string, unknown>[] = [];
          let roundEnv: Record<string, string> = env;
          if (options.githubToken) {
            try {
              // An installation token lives an hour: a fresh one per round.
              roundEnv = { ...env, COPILOT_GITHUB_TOKEN: await options.githubToken() };
            } catch (error) {
              return {
                sessionId: id,
                model: null,
                usage: null,
                apiUsage: null,
                denied: [],
                durationMs: 0,
                failure: {
                  kind: "github",
                  message: `Sift could not get a token for Copilot from its GitHub App: ${error instanceof Error ? error.message : String(error)}`,
                },
                text: null,
              };
            }
          }
          if (session.home) {
            roundEnv = { ...roundEnv, HOME: session.home.dir, TMPDIR: session.home.tmp };
          }
          const grants = runGrants(session);
          const start = boundary.wrap(command, copilotArgs(session, id, prompt), {
            ...grants,
            read: [...grants.read, ...(options.boundaryReadDirs ?? [])],
            openNetwork: true,
          });
          const spawned = await spawnLogged({
            ...start,
            cwd: session.cwd,
            env: roundEnv,
            stdin: "",
            logFile,
            signal: session.signal,
            onLine: (line) => {
              const event = parseLine(line);
              if (!event) return;
              events.push(event);
              session.onEvent?.({ type: "other", raw: event } satisfies AgentEvent);
            },
          });
          const model = findModel(events);
          let failure: RoundResult["failure"] = null;
          if (spawned.stopped) failure = stopFailure(spawned.stopped);
          else if (spawned.code !== 0 || events.length === 0) {
            const said = spawned.stderr.trim().split("\n").slice(-5).join("\n");
            failure = {
              kind: "agent-error",
              message: `The GitHub Copilot CLI ended with exit ${spawned.code ?? spawned.signal}.`,
              ...(said ? { toolMessage: said } : {}),
            };
          }
          return {
            sessionId: id,
            model,
            usage: null,
            apiUsage: null,
            denied: [],
            durationMs: spawned.durationMs,
            failure,
            text: null,
          };
        },
      };
    },
  };
}

export function copilotArgs(options: SessionOptions, sessionId: string, prompt: string): string[] {
  const git = ["log", "show", "diff", "grep"].map((c) => `shell(git ${c}:*)`);
  const commands = options.commands.map((c) => `shell(${[c.program, ...c.args].join(" ")}:*)`);
  const allow = [`write(${options.writeFile})`, ...(commands.length ? [...git, ...commands] : [])];
  return [
    "-p",
    prompt,
    // A new id creates the session; the same id resumes it.
    "--session-id",
    sessionId,
    "--output-format",
    "json",
    "--no-color",
    "--no-ask-user",
    "--no-auto-update",
    "--no-custom-instructions",
    "--disable-builtin-mcps",
    "--disallow-temp-dir",
    "--sync-session=off",
    `--available-tools=${commands.length ? "bash," : ""}view,grep,glob,create,edit,apply_patch`,
    ...allow.map((a) => `--allow-tool=${a}`),
    "--deny-tool=url",
    "--deny-tool=memory",
    "--deny-tool=shell(git push)",
    ...options.readDirs.flatMap((dir) => ["--add-dir", dir]),
    `--model=${options.model}`,
  ];
}

/** The event fields are not documented; take the first thing called a model. */
function findModel(events: Record<string, unknown>[]): string | null {
  let found: string | null = null;
  const walk = (value: unknown) => {
    if (found || !value || typeof value !== "object") return;
    for (const [key, inner] of Object.entries(value)) {
      if (/model$/i.test(key) && typeof inner === "string" && inner) {
        found = inner;
        return;
      }
      walk(inner);
    }
  };
  for (const event of events) walk(event);
  return found;
}
