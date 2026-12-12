// `sift triage <pull request>`: one triage run in the foreground, with its
// progress on the terminal.

import { parseArgs } from "node:util";
import {
  EFFORT_LEVELS,
  PROVIDER_NAMES,
  type AgentEvent,
  type Effort,
  type ProviderName,
} from "@sift/agent";
import { ATTENTION_LABELS } from "@sift/schema";
import { ConfigError, loadConfig } from "./config.ts";
import { openStore } from "./db/open.ts";
import { TokenAccess } from "./github-access.ts";
import { dataPaths, resolveDataDir } from "./paths.ts";
import { runTriage, type Progress, type TriageDeps, type TriageTarget } from "./triage/run.ts";
import { plural } from "./words.ts";

export const TRIAGE_HELP = `Usage: sift triage <pull request> [options]

Runs the triage agent on one pull request and stores the result, which then
shows in the inbox and on the pull request's page. The pull request is a
GitHub address (https://github.com/owner/name/pull/123) or owner/name#123.

Options:
  --provider <name>  claude (Claude Code), copilot (the Copilot CLI), claude-api
                     (the Anthropic API called by Sift itself, paid for by the
                     key in ANTHROPIC_API_KEY), or copilot-sdk (Copilot through
                     its SDK, on the token in COPILOT_GITHUB_TOKEN; untested).
                     Default: agent.provider in config.json
  --model <name>     The model for the agent. Default: agent.model in
                     config.json, else the provider's default (claude-haiku-5-5
                     for Claude Code and claude-api, claude-haiku-5.5 for the
                     Copilot CLI and copilot-sdk)
  --effort <level>   How hard the model thinks: low, medium or high. Default:
                     agent.effort in config.json, else medium
  --data-dir <path>  Where settings and data live. Default: $SIFT_DATA_DIR, else ~/.sift
  -h, --help         Print this help
`;

/** owner/name#number, or the address of a pull request on GitHub or in Sift. */
export function parseTarget(text: string): TriageTarget | null {
  const target = parseAddress(text);
  if (!target || [target.owner, target.name].some((part) => part === "." || part === "..")) {
    return null;
  }
  return target;
}

function parseAddress(text: string): TriageTarget | null {
  const short = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)#(\d+)$/.exec(text.trim());
  if (short?.[1] && short[2]) return { owner: short[1], name: short[2], number: Number(short[3]) };
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const path = /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d+)(\/|$)/.exec(url.pathname);
  if (!path?.[1] || !path[2]) return null;
  const host = url.hostname;
  if (
    host !== "github.com" &&
    host !== "www.github.com" &&
    host !== "localhost" &&
    host !== "127.0.0.1"
  ) {
    return null;
  }
  return { owner: path[1], name: path[2], number: Number(path[3]) };
}

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}m ${String(s).padStart(2, "0")}s` : `${s}s`;
}

/** Prints progress: a line per phase, and while the agent works a line that keeps time. */
class Reporter {
  readonly #out: NodeJS.WriteStream;
  readonly #tty: boolean;
  #ticker: NodeJS.Timeout | undefined;
  #label = "";
  #since = 0;
  #last = "";
  #live = false;

  constructor(out: NodeJS.WriteStream = process.stdout) {
    this.#out = out;
    this.#tty = out.isTTY === true;
  }

  line(text: string): void {
    this.#clear();
    this.#out.write(text + "\n");
    if (this.#ticker) this.#draw();
  }

  timed(label: string, since: number): void {
    this.stopTimer();
    this.#label = label;
    this.#since = since;
    this.#last = "";
    if (this.#tty) {
      this.#ticker = setInterval(() => this.#draw(), 1000);
      this.#draw();
    } else {
      this.#out.write(`${label}…\n`);
      this.#ticker = setInterval(
        () =>
          this.#out.write(
            `  still ${label.toLowerCase()} (${duration(Date.now() - this.#since)})\n`,
          ),
        60_000,
      );
    }
  }

  activity(text: string): void {
    this.#last = text;
  }

  stopTimer(): void {
    if (!this.#ticker) return;
    clearInterval(this.#ticker);
    this.#ticker = undefined;
    if (this.#tty) {
      this.#clear();
      this.#out.write(`${this.#label}: ${duration(Date.now() - this.#since)}\n`);
    }
  }

  #draw(): void {
    if (!this.#tty) return;
    const width = this.#out.columns || 80;
    const head = `${this.#label}… ${duration(Date.now() - this.#since)}`;
    const text = this.#last ? `${head} · ${this.#last}` : head;
    this.#out.write(`\r\x1b[2K${text.slice(0, width - 1)}`);
    this.#live = true;
  }

  #clear(): void {
    if (this.#tty && this.#live) {
      this.#out.write("\r\x1b[2K");
      this.#live = false;
    }
  }
}

function describeEvent(event: AgentEvent, paths: { runs: string }): string | null {
  if (event.type !== "tool") return null;
  const input = event.input.split(paths.runs).join("…").replace(/\s+/g, " ");
  return `${event.name} ${input}`;
}

export interface TriageCommandOptions {
  /** Replaces what the command builds, for tests. */
  deps?: Partial<TriageDeps>;
  out?: NodeJS.WriteStream;
}

/** Run the command. Returns the exit code: 0 stored, 1 failed, 2 wrong usage. */
export async function triageCommand(
  argv: string[],
  options: TriageCommandOptions = {},
): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        provider: { type: "string" },
        model: { type: "string" },
        effort: { type: "string" },
        "data-dir": { type: "string" },
        sample: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error("Run sift triage --help for the options.");
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.help) {
    console.log(TRIAGE_HELP);
    return 0;
  }
  if (values.sample) {
    console.error(
      "sift triage does not run in sample mode: the sample pull request is made up and has no repository to clone.",
    );
    return 2;
  }
  const [address, ...extra] = positionals;
  const target = address ? parseTarget(address) : null;
  if (!target || extra.length > 0) {
    console.error(
      address
        ? `"${address}" is not a pull request. Give a GitHub address or owner/name#123.`
        : "Name the pull request to triage: a GitHub address or owner/name#123.",
    );
    return 2;
  }
  if (
    values.provider !== undefined &&
    !(PROVIDER_NAMES as readonly string[]).includes(values.provider)
  ) {
    console.error(`--provider is one of ${PROVIDER_NAMES.join(", ")} (got ${values.provider}).`);
    return 2;
  }
  const provider = values.provider as ProviderName | undefined;
  if (
    values.effort !== undefined &&
    !(EFFORT_LEVELS as readonly string[]).includes(values.effort)
  ) {
    console.error(`--effort is one of ${EFFORT_LEVELS.join(", ")} (got ${values.effort}).`);
    return 2;
  }
  const effort = values.effort as Effort | undefined;

  const paths = dataPaths(resolveDataDir(values["data-dir"]));
  let config;
  try {
    ({ config } = loadConfig(paths));
  } catch (error) {
    if (error instanceof ConfigError) {
      console.error(error.message);
      return 1;
    }
    throw error;
  }
  const store = options.deps?.store ?? openStore(paths.databaseFile);
  const deps: TriageDeps = {
    store,
    paths,
    config,
    github: new TokenAccess(),
    ...options.deps,
  };
  const report = new Reporter(options.out);
  const runsDir = `${paths.dataDir}/runs/`;

  const stop = new AbortController();
  const onSignal = () => {
    report.line("Stopping…");
    stop.abort("stopped");
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const name = `${target.owner}/${target.name}#${target.number}`;
  const onProgress = (p: Progress) => {
    switch (p.phase) {
      case "reading":
        report.line(`Reading ${name} from GitHub…`);
        break;
      case "preparing":
        report.line(
          `Run ${p.runId}: head ${p.headSha.slice(0, 7)}, ${p.provider}, model ${p.model}, effort ${p.effort}.`,
        );
        report.line("Preparing: clone, diff, inputs…");
        break;
      case "analysing":
        report.timed("Analysing", p.startedAt);
        break;
      case "repairing":
        report.timed(
          `Repairing ${plural(p.problems, "problem")} (round ${p.round} of 3)`,
          p.startedAt,
        );
        break;
      case "checking":
        report.stopTimer();
        report.line("Checking the result…");
        break;
      case "storing":
        report.line("Storing…");
        break;
      case "note":
        report.line(`Note: ${p.text}`);
        break;
      case "event": {
        const text = describeEvent(p.event, { runs: runsDir });
        if (text) report.activity(text);
        break;
      }
    }
  };

  try {
    for (let attempt = 0; ; attempt++) {
      const outcome = await runTriage(deps, {
        ...target,
        provider,
        model: values.model,
        effort,
        signal: stop.signal,
        onProgress,
      });
      report.stopTimer();
      if (outcome.status === "superseded") {
        if (attempt < 2 && !stop.signal.aborted) {
          report.line(
            `The head moved to ${outcome.newHeadSha.slice(0, 7)} while the run was prepared; starting again.`,
          );
          continue;
        }
        report.line(`Not triaged: the pull request's head keeps moving. Try again later.`);
        return 1;
      }
      const cost =
        outcome.usage?.costUsd !== null && outcome.usage?.costUsd !== undefined
          ? `, cost estimate $${outcome.usage.costUsd.toFixed(2)}`
          : "";
      if (outcome.status === "failed") {
        report.line(`Triage failed: ${failureLine(outcome.failure)}`);
        return 1;
      }
      const { summary } = outcome;
      const walk = summary.walkthrough
        ? `walkthrough of ${plural(summary.walkthrough.flows, "flow")} and ${plural(summary.walkthrough.steps, "step")}`
        : "no walkthrough";
      report.line(
        `Triaged ${name} in ${duration(outcome.durationMs)}: tier ${summary.tier}; ` +
          `${summary.files["must-read"]} ${ATTENTION_LABELS["must-read"]}, ` +
          `${summary.files["worth-a-look"]} ${ATTENTION_LABELS["worth-a-look"]}, ` +
          `${summary.files["skim-or-skip"]} ${ATTENTION_LABELS["skim-or-skip"]}; ` +
          `${plural(summary.decisions, "decision")}; ${walk}; ` +
          `${plural(outcome.repairRounds, "repair")}${cost}.`,
      );
      return 0;
    }
  } finally {
    report.stopTimer();
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    if (!options.deps?.store) store.close();
  }
}

function failureLine(failure: { message: string; toolMessage?: string }): string {
  return failure.toolMessage
    ? `${failure.message}\n  The tool said: ${failure.toolMessage.trim().replace(/\n/g, "\n  ")}`
    : failure.message;
}
