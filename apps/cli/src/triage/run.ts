// One triage run, from a pull request to a stored triage or a failure a person
// can act on: check the agent tool, prepare the run's folder, run the agent,
// validate with Sift's own validator against Sift's own copy of the diff,
// send the problems back up to three times, store the result, clean up.
// docs/architecture.md, section 7, describes each step.

import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import {
  provider as realProvider,
  type AgentEvent,
  type AgentFailure,
  type AgentProvider,
  type ProviderName,
  type RoundResult,
  type Usage,
} from "@sift/agent";
import type { Triage, TriageFailureKind } from "@sift/api-types";
import { parseDiff } from "@sift/diff";
import { GitHubError, type PullRequestFull } from "@sift/github";
import {
  agentTools,
  validateTriage,
  type AgentTools,
  type ValidationSummary,
} from "@sift/validator";
import { eq, inArray } from "drizzle-orm";
import type { Config } from "../config.ts";
import type { Store } from "../db/open.ts";
import { repos, triageRuns } from "../db/schema.ts";
import type { GitHubAccess } from "../github-access.ts";
import { SKILL_DIR, type DataPaths } from "../paths.ts";
import { saveSnapshot } from "../pull-request-store.ts";
import {
  addWorktree,
  fetchPullRequest,
  prefetchCommits,
  githubRemote,
  removeWorktree,
  type Remote,
} from "./clones.ts";
import { GitError } from "./git.ts";
import { ingest } from "./ingest.ts";
import { copyGuidance, diffOfRecord, prJson } from "./inputs.ts";
import { repairPrompt, triagePrompt } from "./prompt.ts";

function ignore(): void {
  // Nothing to do.
}

/** Repairs after the first attempt. */
export const MAX_REPAIRS = 3;
/** Run folders kept after a run; older ones are deleted, because they contain code. */
export const KEPT_RUNS = 10;

export interface TriageTarget {
  owner: string;
  name: string;
  number: number;
}

export interface TriageDeps {
  store: Store;
  paths: DataPaths;
  config: Config;
  github: GitHubAccess;
  /** The provider of a name; the real ones by default. */
  providers?: (name: ProviderName) => AgentProvider;
  /** Where git fetches a repository from; github.com with the token by default. */
  remote?: (owner: string, name: string, token: string) => Remote;
  tools?: AgentTools;
  skillDir?: string;
  platform?: NodeJS.Platform;
  now?: () => Date;
}

export type Progress =
  | { phase: "reading" }
  | { phase: "preparing"; runId: number; headSha: string; provider: string; model: string }
  | { phase: "analysing"; round: number; startedAt: number }
  | { phase: "checking"; round: number }
  | { phase: "repairing"; round: number; problems: number; startedAt: number }
  | { phase: "storing" }
  | { phase: "note"; text: string }
  | { phase: "event"; event: AgentEvent };

export interface TriageRequest extends TriageTarget {
  provider?: ProviderName;
  model?: string;
  /** A queued row to run instead of a new one. */
  runId?: number;
  /** Stops the run; its folder is cleaned up as after any other end. */
  signal?: AbortSignal;
  /**
   * After `signal` stopped the run: how its row ends. Superseded, or failed
   * with a sentence; by default failed with "The run was stopped."
   */
  stopped?: () =>
    | { status: "superseded" }
    | { status: "failed"; kind: TriageFailureKind; message: string }
    | undefined;
  onProgress?: (progress: Progress) => void;
}

interface Common {
  runId: number | null;
  durationMs: number;
  repairRounds: number;
  model: string | null;
  usage: Usage | null;
  notes: string[];
}

export type TriageOutcome =
  | (Common & {
      status: "succeeded";
      runId: number;
      headSha: string;
      summary: ValidationSummary;
    })
  | (Common & { status: "failed"; failure: AgentFailure })
  | (Common & { status: "superseded"; runId: number; headSha: string; newHeadSha: string });

const PROBLEMS_IN_ERROR = 5;

/** A hash of the skill's text, so a stored run says which skill made it. */
export function skillVersion(dir: string): string {
  const hash = createHash("sha256");
  for (const file of ["SKILL.md", "references/schema.md"]) {
    hash.update(readFileSync(join(dir, file)));
  }
  return hash.digest("hex").slice(0, 12);
}

function sentence(failure: AgentFailure, label: string): string {
  if (!failure.toolMessage) return failure.message;
  return `${failure.message} ${label} said: “${failure.toolMessage.trim()}”`;
}

/** Problems with the output file, or the accepted triage. */
function check(
  file: string,
  diffText: string,
  target: TriageTarget,
  headSha: string,
): { ok: true; triage: Triage; summary: ValidationSummary } | { ok: false; problems: string[] } {
  if (!existsSync(file)) return { ok: false, problems: [`${file} was not written.`] };
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, problems: [`${file} is not valid JSON: ${reason}`] };
  }
  const result = validateTriage(data, diffText);
  const problems = result.ok ? [] : [...result.problems];
  // The validator cannot know which pull request the triage is meant to be of.
  const pr = (data as { pr?: Record<string, unknown> } | null)?.pr;
  if (pr && typeof pr === "object") {
    const repo = `${target.owner}/${target.name}`;
    if (typeof pr.repo === "string" && pr.repo.toLowerCase() !== repo.toLowerCase()) {
      problems.push(`pr.repo must be "${repo}"`);
    }
    if (typeof pr.number === "number" && pr.number !== target.number) {
      problems.push(`pr.number must be ${target.number}`);
    }
    if (typeof pr.headSha === "string" && pr.headSha !== headSha) {
      problems.push(`pr.headSha must be "${headSha}", the head commit of the diff`);
    }
  }
  if (problems.length > 0 || !result.ok) return { ok: false, problems };
  return { ok: true, triage: result.triage, summary: result.summary };
}

/** Delete run folders beyond the newest `keep`, and checkouts left by runs no longer running. */
export async function pruneRuns(
  deps: Pick<TriageDeps, "store" | "paths">,
  keep: number = KEPT_RUNS,
): Promise<void> {
  const dir = join(deps.paths.dataDir, "runs");
  if (!existsSync(dir)) return;
  const ids = readdirSync(dir)
    .filter((name) => /^\d+$/.test(name))
    .map(Number)
    .sort((a, b) => b - a);
  const running = new Set(
    deps.store.db
      .select({ id: triageRuns.id })
      .from(triageRuns)
      .where(inArray(triageRuns.status, ["running"]))
      .all()
      .map((row) => row.id),
  );
  for (const [index, id] of ids.entries()) {
    if (running.has(id)) continue;
    const folder = join(dir, String(id));
    if (index >= keep) rmSync(folder, { recursive: true, force: true });
    else if (existsSync(join(folder, "checkout"))) {
      rmSync(join(folder, "checkout"), { recursive: true, force: true });
    }
  }
}

/**
 * Triage one pull request. Never throws for a failure a person can act on:
 * those end the run's row with a sentence and come back as `failed`.
 */
export async function runTriage(deps: TriageDeps, request: TriageRequest): Promise<TriageOutcome> {
  const { store, config } = deps;
  const { db } = store;
  const now = deps.now ?? (() => new Date());
  const started = Date.now();
  const progress = request.onProgress ?? ignore;
  const providerName = request.provider ?? config.agent.provider;
  const agent = (deps.providers ?? realProvider)(providerName);
  const model = request.model ?? config.agent.model ?? agent.defaultModel;
  const timeLimitMs = config.triage.timeoutMinutes * 60_000;

  // One signal for a stop from outside and for the time limit.
  const controller = new AbortController();
  const onStop = () => controller.abort("stopped");
  if (request.signal?.aborted) onStop();
  request.signal?.addEventListener("abort", onStop, { once: true });
  const timer = setTimeout(() => controller.abort("time-limit"), timeLimitMs);
  const signal = controller.signal;

  const state: Common & { headSha: string | null; skill: string | null } = {
    runId: request.runId ?? null,
    durationMs: 0,
    repairRounds: 0,
    model: null,
    usage: null,
    notes: [],
    headSha: null,
    skill: null,
  };
  const timings: Record<string, number> = {};
  let phaseStart = Date.now();
  const lap = (name: string) => {
    timings[name] = (timings[name] ?? 0) + (Date.now() - phaseStart);
    phaseStart = Date.now();
  };
  const runFields = () => ({
    model: state.model ?? model,
    repairRounds: state.repairRounds,
    usage: state.usage ? ({ ...state.usage } as Record<string, unknown>) : null,
    notes: state.notes,
    timings,
    skillVersion: state.skill,
  });

  const stopFailure = (): AgentFailure =>
    signal.reason === "time-limit"
      ? {
          kind: "time-limit",
          message: `The run reached its time limit of ${config.triage.timeoutMinutes} minutes and was stopped. For a large pull request, raise triage.timeoutMinutes in config.json.`,
        }
      : { kind: "stopped", message: "The run was stopped." };

  const fail = (failure: AgentFailure): TriageOutcome => {
    const ended = signal.aborted && failure.kind !== "usage-limit" ? stopFailure() : failure;
    // Stopped from outside: whoever stopped it says what the row should say.
    const outside = signal.reason === "stopped" ? request.stopped?.() : undefined;
    if (state.runId !== null) {
      db.update(triageRuns)
        .set({
          ...runFields(),
          ...(outside?.status === "superseded"
            ? { status: "superseded", error: null, failureKind: null }
            : {
                status: "failed",
                error: outside?.message ?? sentence(ended, agent.label),
                failureKind: outside?.kind ?? ended.kind,
              }),
          finishedAt: now(),
        })
        .where(eq(triageRuns.id, state.runId))
        .run();
    }
    return { ...state, status: "failed", failure: ended, durationMs: Date.now() - started };
  };

  let runDir: string | null = null;
  let clone: string | null = null;
  try {
    // Which pull request, and which head.
    progress({ phase: "reading" });
    let full: PullRequestFull;
    let login: string;
    try {
      ({ full, login } = await deps.github.use(async (session) => ({
        full: await session.client.pullRequest(request.owner, request.name, request.number),
        login: session.viewer.login,
      })));
    } catch (error) {
      if (error instanceof GitHubError) return fail({ kind: "github", message: error.message });
      throw error;
    }
    const pr = saveSnapshot(db, full.snapshot, now());
    const headSha = full.snapshot.headSha;
    state.headSha = headSha;

    if (state.runId === null) {
      state.runId = db
        .insert(triageRuns)
        .values({
          pullRequestId: pr.id,
          headSha,
          status: "running",
          requestedBy: login,
          provider: providerName,
          model,
          startedAt: now(),
        })
        .returning({ id: triageRuns.id })
        .get().id;
    } else {
      const queued = db
        .select({ headSha: triageRuns.headSha })
        .from(triageRuns)
        .where(eq(triageRuns.id, state.runId))
        .get();
      if (queued && queued.headSha !== headSha) {
        // Pushed to while the run waited. A run of the new head replaces it.
        const runId = state.runId;
        state.notes.push(
          `The pull request's head moved from ${queued.headSha.slice(0, 7)} to ${headSha.slice(0, 7)} while the run waited.`,
        );
        db.update(triageRuns)
          .set({ status: "superseded", notes: state.notes, finishedAt: now() })
          .where(eq(triageRuns.id, runId))
          .run();
        return {
          ...state,
          status: "superseded",
          runId,
          headSha: queued.headSha,
          newHeadSha: headSha,
          durationMs: Date.now() - started,
        };
      }
      db.update(triageRuns)
        .set({ status: "running", startedAt: now(), provider: providerName, model })
        .where(eq(triageRuns.id, state.runId))
        .run();
    }
    const runId = state.runId;
    progress({ phase: "preparing", runId, headSha, provider: agent.label, model });

    if ((deps.platform ?? process.platform) === "win32") {
      return fail({
        kind: "unsupported-platform",
        message:
          "Triage does not run on Windows yet: the agent's sandbox needs macOS or Linux. The pull request can still be read in Sift.",
      });
    }
    if (!agent.tested) {
      const text = `The ${agent.label} provider has never been tested against the real tool. Expect it to fail; Sift's README says how to help test it.`;
      state.notes.push(text);
      progress({ phase: "note", text });
    }
    const checked = await agent.check();
    if (!checked.ok) return fail(checked.failure);

    // Prepare: Sift's clone, the diff of record, the inputs, the skill, the worktree.
    const skillDir = deps.skillDir ?? SKILL_DIR;
    state.skill = skillVersion(skillDir);
    const tools = deps.tools ?? agentTools();
    mkdirSync(deps.paths.dataDir, { recursive: true, mode: 0o700 });
    const dataDir = realpathSync(deps.paths.dataDir);
    runDir = join(dataDir, "runs", String(runId));
    rmSync(runDir, { recursive: true, force: true });
    const dirs = {
      checkout: join(runDir, "checkout"),
      input: join(runDir, "input"),
      out: join(runDir, "out"),
      skill: join(runDir, "skill"),
      tools: join(runDir, "tools"),
      log: join(runDir, "log"),
    };
    for (const dir of [dirs.input, dirs.out, dirs.tools, dirs.log]) {
      mkdirSync(dir, { recursive: true });
    }

    let token: string;
    try {
      token = await deps.github.token();
    } catch (error) {
      if (error instanceof GitHubError) return fail({ kind: "github", message: error.message });
      throw error;
    }
    const remote = (deps.remote ?? githubRemote)(request.owner, request.name, token);
    const reposDir = join(dataDir, "repos");
    let fetched;
    try {
      fetched = await fetchPullRequest({
        reposDir,
        owner: full.snapshot.repo.owner,
        name: full.snapshot.repo.name,
        number: request.number,
        baseRef: full.snapshot.baseRef,
        baseSha: full.baseSha,
        remote,
        signal,
      });
      clone = fetched.clone;
    } catch (error) {
      if (signal.aborted) return fail(stopFailure());
      if (error instanceof GitError) return fail(gitFailure(error, request));
      throw error;
    }
    db.update(repos).set({ clonePath: fetched.clone }).where(eq(repos.id, pr.repoId)).run();

    if (fetched.headSha !== headSha) {
      // Pushed to while Sift prepared. A run of the new head replaces this one.
      const text = `The pull request's head moved from ${headSha.slice(0, 7)} to ${fetched.headSha.slice(0, 7)} while the run was prepared.`;
      state.notes.push(text);
      db.update(triageRuns)
        .set({ ...runFields(), status: "superseded", error: null, finishedAt: now() })
        .where(eq(triageRuns.id, runId))
        .run();
      return {
        ...state,
        status: "superseded",
        runId,
        headSha,
        newHeadSha: fetched.headSha,
        durationMs: Date.now() - started,
      };
    }

    let diffText: string;
    let guidance: string[];
    try {
      diffText = await diffOfRecord(fetched.clone, fetched.mergeBase, headSha, remote, signal);
      guidance = await copyGuidance(
        fetched.clone,
        fetched.mergeBase,
        join(dirs.input, "guidance"),
        remote,
        signal,
      );
    } catch (error) {
      if (signal.aborted) return fail(stopFailure());
      if (error instanceof GitError) return fail(gitFailure(error, request));
      throw error;
    }
    const parsed = parseDiff(diffText);
    if (parsed.files.length === 0) {
      return fail({
        kind: "git",
        message:
          "The pull request changes nothing between its base and its head, so there is nothing to triage.",
      });
    }
    if (parsed.files.length !== full.changedFiles) {
      state.notes.push(
        `The diff from the clone has ${parsed.files.length} files; GitHub reports ${full.changedFiles}.`,
      );
    }
    const files = {
      diff: join(dirs.input, "pr.diff"),
      prJson: join(dirs.input, "pr.json"),
      output: join(dirs.out, "sift-triage.json"),
    };
    writeFileSync(files.diff, diffText);
    writeFileSync(
      files.prJson,
      JSON.stringify(prJson(full, parsed, headSha, fetched.baseSha), null, 2) + "\n",
    );
    cpSync(skillDir, dirs.skill, {
      recursive: true,
      filter: (source) => !source.includes("__pycache__"),
    });
    try {
      await prefetchCommits(fetched.clone, fetched.mergeBase, headSha, remote, signal);
    } catch (error) {
      if (signal.aborted) return fail(stopFailure());
      if (!(error instanceof GitError)) throw error;
      // Not needed for a triage; the agent's `git show` of a commit may fail.
      state.notes.push(
        `The contents of the pull request's commits could not be fetched: ${error.message}`,
      );
    }
    try {
      await addWorktree(fetched.clone, dirs.checkout, headSha, remote, signal);
    } catch (error) {
      if (signal.aborted) return fail(stopFailure());
      if (error instanceof GitError) return fail(gitFailure(error, request));
      throw error;
    }
    // Claude Code allows a command only when the paths it names are in a
    // folder the agent may read, so each command is a launcher in the run's
    // folder that loads Sift's own.
    const launchers = {
      validate: join(dirs.tools, "sift-validate.mjs"),
      annotate: join(dirs.tools, "sift-annotate.mjs"),
    };
    writeFileSync(launchers.validate, `import ${JSON.stringify(tools.validate)};\n`);
    writeFileSync(launchers.annotate, `import ${JSON.stringify(tools.annotate)};\n`);
    const prompt = triagePrompt(
      {
        skill: dirs.skill,
        input: dirs.input,
        diff: files.diff,
        prJson: files.prJson,
        guidance: join(dirs.input, "guidance"),
        output: files.output,
      },
      { node: tools.node, ...launchers },
      guidance,
    );
    writeFileSync(join(dirs.log, "prompt.txt"), prompt + "\n");
    // Sift's own copy, which the agent cannot reach.
    writeFileSync(join(dirs.log, "pr.diff"), diffText);
    lap("prepare");

    // Run, check, repair.
    const session = agent.session({
      cwd: dirs.checkout,
      readDirs: [dirs.input, dirs.out, dirs.skill, dirs.tools],
      commandReadDirs: [fetched.clone, ...tools.readDirs],
      // The home folder is closed to commands; this closes the rest of the
      // data folder too when it is elsewhere.
      denyReadDirs: closedAround(dataDir, [
        dirs.checkout,
        dirs.input,
        dirs.out,
        dirs.skill,
        dirs.tools,
        fetched.clone,
      ]),
      writeFile: files.output,
      commands: [
        { program: tools.node, args: [launchers.validate] },
        { program: tools.node, args: [launchers.annotate] },
      ],
      model,
      logDir: dirs.log,
      signal,
      onEvent: (event) => progress({ phase: "event", event }),
    });
    let text = prompt;
    for (let round = 0; round <= MAX_REPAIRS; round++) {
      const roundStart = Date.now();
      progress(
        round === 0
          ? { phase: "analysing", round, startedAt: roundStart }
          : {
              phase: "repairing",
              round,
              problems: Number(/^(\d+) problem/m.exec(text)?.[1] ?? 0),
              startedAt: roundStart,
            },
      );
      const result: RoundResult = await session.send(text);
      state.model ??= result.model;
      // Claude Code reports the session's totals after each round.
      state.usage = result.usage ?? state.usage;
      if (result.denied.length > 0) {
        state.notes.push(`Round ${round}: the tool refused ${result.denied.join("; ")}`);
      }
      lap("agent");
      if (result.failure) return fail(result.failure);

      progress({ phase: "checking", round });
      const verdict = check(files.output, diffText, request, headSha);
      writeFileSync(
        join(dirs.log, `check-${round}.txt`),
        verdict.ok ? "OK\n" : verdict.problems.join("\n") + "\n",
      );
      lap("check");
      if (verdict.ok) {
        progress({ phase: "storing" });
        ingest(db, {
          runId,
          pullRequestId: pr.id,
          headSha,
          baseSha: fetched.mergeBase,
          diffText,
          triage: verdict.triage,
          run: runFields(),
          finishedAt: now(),
        });
        lap("store");
        db.update(triageRuns).set({ timings }).where(eq(triageRuns.id, runId)).run();
        return {
          ...state,
          status: "succeeded",
          runId,
          headSha,
          summary: verdict.summary,
          durationMs: Date.now() - started,
        };
      }
      if (round === MAX_REPAIRS) {
        const shown = verdict.problems.slice(0, PROBLEMS_IN_ERROR).join("; ");
        const more =
          verdict.problems.length > PROBLEMS_IN_ERROR
            ? ` and ${verdict.problems.length - PROBLEMS_IN_ERROR} more`
            : "";
        return fail({
          kind: "invalid-output",
          message: `The triage still had ${verdict.problems.length} problem(s) after ${MAX_REPAIRS} repairs, so it was not stored. Run it again; a different model may do better. The problems: ${shown}${more}.`,
        });
      }
      state.repairRounds = round + 1;
      text = repairPrompt(files.output, verdict.problems);
    }
    throw new Error("unreachable");
  } catch (error) {
    // Anything unexpected still ends the run's row.
    const reason = error instanceof Error ? error.message : String(error);
    return fail({ kind: "agent-error", message: `The run failed unexpectedly: ${reason}` });
  } finally {
    clearTimeout(timer);
    request.signal?.removeEventListener("abort", onStop);
    if (runDir) {
      const checkout = join(runDir, "checkout");
      if (clone) await removeWorktree(clone, checkout);
      else rmSync(checkout, { recursive: true, force: true });
    }
    await pruneRuns(deps).catch(ignore);
  }
}

/**
 * Everything under `root` except the `open` folders and the folders that lead
 * to them. A sandbox rule that denies a folder wins over one that allows a
 * folder inside it, so the folders leading to an open one are left out.
 */
export function closedAround(root: string, open: string[]): string[] {
  const closed: string[] = [];
  const walk = (dir: string) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(dir, name);
      if (open.includes(path)) continue;
      if (open.some((target) => target.startsWith(path + sep))) walk(path);
      else closed.push(path);
    }
  };
  walk(root);
  return closed;
}

function gitFailure(error: GitError, target: TriageTarget): AgentFailure {
  const repo = `${target.owner}/${target.name}`;
  const toolMessage = error.stderr
    .split("\n")
    .filter((l) => l.trim() && !l.startsWith("hint:"))
    .slice(-3)
    .join("\n");
  if (error.kind === "access") {
    return {
      kind: "git",
      message: `Git could not read ${repo} with your GitHub token. Check that \`gh auth status\` shows an account that can read it, and for an organisation with single sign-on, that the token is authorised for it.`,
      toolMessage,
    };
  }
  if (error.kind === "network") {
    return {
      kind: "git",
      message: `Git could not reach GitHub to fetch ${repo}. Check the connection and try again.`,
      toolMessage,
    };
  }
  return { kind: "git", message: `Git could not prepare ${repo}: ${error.message}`, toolMessage };
}
