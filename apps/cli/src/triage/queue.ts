// The triage queue: one worker inside the Sift process that runs the triage
// runs kept in `triage_runs`, one at a time. The person's own requests run
// before automatic ones; a run for a newer head replaces runs for older ones;
// a run can be cancelled; Sift stops a running run when it exits and marks a
// run it finds still running at start as failed. docs/architecture.md,
// section 7, has the order and the triggers.

import { provider as realProvider, type AgentProvider, type ProviderName } from "@sift/agent";
import type {
  ProviderCheck,
  QueuedRun,
  SettingsResponse,
  TriageState,
  TriageTrigger,
} from "@sift/api-types";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  ENV_SETTING_NAMES,
  FILE_SETTING_KEYS,
  settingNames,
  type Config,
  type SettingsOrigin,
} from "../config.ts";
import type { Store } from "../db/open.ts";
import { inboxEntries, pullRequests, repos, triageRuns } from "../db/schema.ts";
import type { GitHubAccess } from "../github-access.ts";
import { silent, type Logger } from "../log.ts";
import type { DataPaths } from "../paths.ts";
import { saveSnapshot, type PullRequestRow } from "../pull-request-store.ts";
import { hasTriage, toRun, triageState, type LiveRun } from "../triage-read.ts";
import {
  limitReached,
  LimitReachedError,
  spending,
  startRefused,
  type LimitReached,
  type RunLimits,
} from "./limits.ts";
import { runTriage, type TriageDeps, type TriageOutcome } from "./run.ts";

/** A provider check this old is done again before it decides anything. */
const CHECK_TTL_MS = 10 * 60_000;
/** How long closing waits for the running run to stop and clean up. */
const CLOSE_WAIT_MS = 10_000;

export const SENTENCES = {
  cancelled: "You cancelled this run. Start it again when you want a triage.",
  closed: "Sift was closed while this run was in progress, so the run was stopped. Run it again.",
  interrupted:
    "Sift stopped while this run was in progress, so the run did not finish. Run it again.",
} as const;

/** What the queue needs besides the run's own dependencies. */
export interface QueueOptions extends Pick<
  TriageDeps,
  "providers" | "remote" | "tools" | "skillDir"
> {
  store: Store;
  paths: DataPaths;
  config: Config;
  /** How runs reach GitHub, unless `accessFor` says otherwise. One of the two is needed. */
  access?: GitHubAccess;
  /**
   * How one run reaches GitHub: as the person who caused it, or as Sift's
   * GitHub App. `access` when not given.
   */
  accessFor?: (run: RunCause) => GitHubAccess;
  /** The agent of one run's repository, in place of `providers`, such as one billed to its organization. */
  providerFor?: (name: ProviderName, repo: { owner: string; name: string }) => AgentProvider;
  /** Whether automatic triage is on for a person; `config.triage.auto` when not given. */
  autoTriageFor?: (login: string) => boolean;
  /** How many runs a day, and how much money, the deployment allows. None when not given. */
  limits?: RunLimits;
  /** Why Sift starts no runs at all, such as sample data. Null when it does. */
  disabled?: string | null;
  /** Where the settings came from; config.json in the data directory by default. */
  origin?: SettingsOrigin;
  log?: Logger;
  now?: () => Date;
}

/** Who caused a run, and of which repository. */
export interface RunCause {
  requestedBy: string;
  trigger: TriageTrigger;
  owner: string;
  name: string;
}

interface Current extends LiveRun {
  pullRequestId: number;
  headSha: string;
  trigger: TriageTrigger;
  requestedBy: string;
  controller: AbortController;
  /** Why the queue stopped it; null when it was not stopped. */
  stopping: "cancelled" | "replaced" | "closing" | null;
  done: Promise<void>;
}

export class TriageQueue {
  readonly #options: QueueOptions;
  readonly #now: () => Date;
  #current: Current | null = null;
  #started = false;
  #closed = false;
  #check: { result: ProviderCheck; at: number } | null = null;
  #checking: Promise<ProviderCheck> | null = null;
  #idle: (() => void)[] = [];

  readonly #log: Logger;

  constructor(options: QueueOptions) {
    this.#options = options;
    this.#now = options.now ?? (() => new Date());
    this.#log = options.log ?? silent;
  }

  get #origin(): SettingsOrigin {
    return this.#options.origin ?? { source: "file", configFile: this.#options.paths.configFile };
  }

  /** Why Sift starts no runs; null when it does. */
  get disabled(): string | null {
    return this.#options.disabled ?? null;
  }

  get #db() {
    return this.#options.store.db;
  }

  #provider(): AgentProvider {
    const name: ProviderName = this.#options.config.agent.provider;
    return (this.#options.providers ?? realProvider)(name);
  }

  /**
   * Mark runs left running by an earlier Sift as failed, and run what is
   * queued. Does nothing when runs are disabled. The provider is checked when
   * something needs to know, not here.
   */
  start(): void {
    if (this.disabled || this.#started) return;
    this.#started = true;
    this.#db
      .update(triageRuns)
      .set({
        status: "failed",
        failureKind: "interrupted",
        error: SENTENCES.interrupted,
        finishedAt: this.#now(),
      })
      .where(eq(triageRuns.status, "running"))
      .run();
    this.#kick();
  }

  /**
   * Stop the running run and start no other. Waits until it has cleaned up,
   * or a few seconds at most.
   */
  async close(): Promise<void> {
    this.#closed = true;
    const current = this.#current;
    if (current) {
      current.stopping = "closing";
      current.controller.abort();
      await Promise.race([
        current.done,
        new Promise((resolve) => setTimeout(resolve, CLOSE_WAIT_MS).unref()),
      ]);
    }
    for (const resolve of this.#idle.splice(0)) resolve();
  }

  /** Resolves once nothing is queued or running. For tests and the command line. */
  idle(): Promise<void> {
    if (!this.#current && !this.#nextRow()) return Promise.resolve();
    return new Promise((resolve) => this.#idle.push(resolve));
  }

  // -------------------------------------------------------------------------
  // What starts a run

  /** The person opened the page of a pull request. Starts a run when its head has none. */
  async opened(pr: PullRequestRow, login: string): Promise<void> {
    if (pr.state !== "open" || !this.#wanted(pr)) return;
    if (!(await this.check())?.ok) return;
    if (this.#closed || !this.#wanted(pr)) return;
    this.#enqueue(pr, "opened", login);
  }

  /** The limit that refuses one more run caused by this person; null without limits. */
  #limit(login: string, trigger: TriageTrigger): LimitReached | null {
    const limits = this.#options.limits;
    return limits ? limitReached(this.#db, limits, { login, trigger }, this.#now()) : null;
  }

  /**
   * An inbox refresh ended. With automatic triage on, starts a run for each
   * open pull request that requests the person's review and has none of its head.
   */
  async refreshed(login: string): Promise<void> {
    if (this.disabled || this.#closed) return;
    const global = this.#options.autoTriageFor?.(login) ?? this.#options.config.triage.auto;
    const candidates = this.#db
      .select({ pr: pullRequests, auto: repos.autoTriage })
      .from(inboxEntries)
      .innerJoin(pullRequests, eq(pullRequests.id, inboxEntries.pullRequestId))
      .innerJoin(repos, eq(repos.id, pullRequests.repoId))
      .where(
        and(
          eq(inboxEntries.userLogin, login),
          eq(inboxEntries.reviewRequested, true),
          eq(pullRequests.state, "open"),
        ),
      )
      .orderBy(asc(pullRequests.githubUpdatedAt))
      .all()
      .filter(({ pr, auto }) => (auto ?? global) && this.#wanted(pr));
    if (candidates.length === 0) return;
    if (!(await this.check())?.ok) return;
    for (const { pr } of candidates) {
      if (this.#closed) return;
      // Read again: another trigger may have started one meanwhile.
      const fresh = this.#db.select().from(pullRequests).where(eq(pullRequests.id, pr.id)).get();
      if (fresh && fresh.headSha === pr.headSha && this.#wanted(fresh)) {
        // The limits are the same for the rest: one refusal says it for all.
        if (this.#enqueue(fresh, "automatic", login)) return;
      }
    }
  }

  /**
   * The person asked for a run. Reads the pull request from GitHub, as them,
   * for its head; runs even when the head has a triage or its last run failed.
   * @throws GitHubError when GitHub cannot say
   * @throws LimitReachedError when the deployment's limit for the day is reached
   */
  async ask(
    access: GitHubAccess,
    owner: string,
    name: string,
    number: number,
  ): Promise<PullRequestRow> {
    const { full, login } = await access.use(async ({ client, viewer }) => ({
      full: await client.pullRequest(owner, name, number),
      login: viewer.login,
    }));
    const pr = saveSnapshot(this.#db, full.snapshot, this.#now());
    if (!this.disabled && !this.#closed) {
      const refused = this.#enqueue(pr, "asked", login);
      if (refused) throw new LimitReachedError(refused);
    }
    return pr;
  }

  /** Cancel the queued and running runs of a pull request. Returns whether there was one. */
  cancel(pullRequestId: number): boolean {
    let found = false;
    const current = this.#current;
    if (current?.pullRequestId === pullRequestId && !current.stopping) {
      current.stopping = "cancelled";
      current.controller.abort();
      found = true;
    }
    const changed = this.#db
      .update(triageRuns)
      .set({
        status: "failed",
        failureKind: "cancelled",
        error: SENTENCES.cancelled,
        finishedAt: this.#now(),
      })
      .where(and(eq(triageRuns.pullRequestId, pullRequestId), eq(triageRuns.status, "queued")))
      .run();
    return found || changed.changes > 0;
  }

  /** Should a run start for this pull request's head without the person asking? */
  #wanted(pr: PullRequestRow): boolean {
    if (this.disabled || this.#closed) return false;
    if (hasTriage(this.#db, pr.id, pr.headSha)) return false;
    const last = this.#db
      .select({ status: triageRuns.status })
      .from(triageRuns)
      .where(and(eq(triageRuns.pullRequestId, pr.id), eq(triageRuns.headSha, pr.headSha)))
      .orderBy(sql`${triageRuns.id} desc`)
      .limit(1)
      .get();
    // Active already, or failed: once is enough unless the person asks.
    return !last || last.status === "succeeded" || last.status === "superseded";
  }

  /**
   * Queue a run of the pull request's head, replacing runs of other heads.
   * Returns the limit that refused a new run, or null.
   */
  #enqueue(pr: PullRequestRow, trigger: TriageTrigger, login: string): LimitReached | null {
    let id: number;
    try {
      id = this.#insert(pr, trigger, login);
    } catch (error) {
      // Refused: the transaction is rolled back, so runs of other heads stay queued.
      if (!(error instanceof LimitReachedError)) throw error;
      this.#log("run.refused", { pullRequest: pr.id, trigger, limit: error.reached.limit });
      return error.reached;
    }
    this.#log("run.queued", { run: id, pullRequest: pr.id, head: pr.headSha, trigger });
    const current = this.#current;
    if (current?.pullRequestId === pr.id && current.headSha !== pr.headSha && !current.stopping) {
      current.stopping = "replaced";
      current.controller.abort();
    }
    this.#kick();
    return null;
  }

  /** The transaction of `#enqueue`. @throws LimitReachedError, which rolls it back */
  #insert(pr: PullRequestRow, trigger: TriageTrigger, login: string): number {
    return this.#db.transaction((tx): number => {
      tx.update(triageRuns)
        .set({ status: "superseded", finishedAt: this.#now() })
        .where(
          and(
            eq(triageRuns.pullRequestId, pr.id),
            eq(triageRuns.status, "queued"),
            ne(triageRuns.headSha, pr.headSha),
          ),
        )
        .run();
      const active = tx
        .select()
        .from(triageRuns)
        .where(
          and(
            eq(triageRuns.pullRequestId, pr.id),
            eq(triageRuns.headSha, pr.headSha),
            inArray(triageRuns.status, ["queued", "running"]),
          ),
        )
        .orderBy(sql`${triageRuns.id} desc`)
        .limit(1)
        .get();
      if (active) {
        // The person's own request moves an automatic one up.
        if (trigger !== "automatic" && active.trigger === "automatic") {
          tx.update(triageRuns).set({ trigger }).where(eq(triageRuns.id, active.id)).run();
        }
        return active.id;
      }
      const refused = this.#limit(login, trigger);
      if (refused) throw new LimitReachedError(refused);
      const agent = this.#provider();
      return tx
        .insert(triageRuns)
        .values({
          pullRequestId: pr.id,
          headSha: pr.headSha,
          status: "queued",
          trigger,
          requestedBy: login,
          provider: agent.name,
          model: this.#options.config.agent.model ?? agent.defaultModel,
          effort: this.#options.config.agent.effort,
          queuedAt: this.#now(),
        })
        .returning({ id: triageRuns.id })
        .get().id;
    });
  }

  // -------------------------------------------------------------------------
  // The worker

  #nextRow() {
    return this.#db
      .select({ run: triageRuns, pr: pullRequests, repo: repos })
      .from(triageRuns)
      .innerJoin(pullRequests, eq(pullRequests.id, triageRuns.pullRequestId))
      .innerJoin(repos, eq(repos.id, pullRequests.repoId))
      .where(eq(triageRuns.status, "queued"))
      .orderBy(sql`${triageRuns.trigger} = 'automatic'`, asc(triageRuns.id))
      .limit(1)
      .get();
  }

  /** The limit that keeps a queued run from starting: the day's money, spent while it waited. */
  #startRefused(trigger: TriageTrigger): LimitReached | null {
    const limits = this.#options.limits;
    return limits ? startRefused(this.#db, limits, trigger, this.#now()) : null;
  }

  #kick(): void {
    if (this.disabled || !this.#started || this.#closed || this.#current) return;
    let next = this.#nextRow();
    let refused: LimitReached | null;
    while (next && (refused = this.#startRefused(next.run.trigger))) {
      this.#db
        .update(triageRuns)
        .set({
          status: "failed",
          failureKind: "usage-limit",
          error: refused.message,
          finishedAt: this.#now(),
        })
        .where(eq(triageRuns.id, next.run.id))
        .run();
      this.#log("run.refused", {
        run: next.run.id,
        pullRequest: next.pr.id,
        trigger: next.run.trigger,
        limit: refused.limit,
      });
      next = this.#nextRow();
    }
    if (!next) {
      for (const resolve of this.#idle.splice(0)) resolve();
      return;
    }
    const current: Current = {
      runId: next.run.id,
      pullRequestId: next.pr.id,
      headSha: next.run.headSha,
      trigger: next.run.trigger,
      requestedBy: next.run.requestedBy,
      phase: "preparing",
      round: null,
      since: this.#now(),
      controller: new AbortController(),
      stopping: null,
      done: Promise.resolve(),
    };
    this.#current = current;
    // Running from now on, for the pages and the count of runs ahead of others.
    this.#db
      .update(triageRuns)
      .set({ status: "running", startedAt: this.#now() })
      .where(eq(triageRuns.id, current.runId))
      .run();
    current.done = this.#run(current, next.repo.owner, next.repo.name, next.pr.number)
      .catch((error: unknown) => {
        console.error(error);
      })
      .finally(() => {
        this.#current = null;
        this.#kick();
      });
  }

  async #run(current: Current, owner: string, name: string, number: number): Promise<void> {
    const { store, paths, config } = this.#options;
    const access =
      this.#options.accessFor?.({
        requestedBy: current.requestedBy,
        trigger: current.trigger,
        owner,
        name,
      }) ?? this.#options.access;
    if (!access) throw new Error("The queue has no way to reach GitHub.");
    const providerFor = this.#options.providerFor;
    const phase = (next: Current["phase"], round: number | null = null) => {
      if (current.phase === next && current.round === round) return;
      current.phase = next;
      current.round = round;
      current.since = this.#now();
      this.#log("run.phase", { run: current.runId, phase: next, round });
    };
    this.#log("run.started", {
      run: current.runId,
      repo: `${owner}/${name}`,
      number,
      head: current.headSha,
      trigger: current.trigger,
    });
    // How a run the queue stopped ends, for its row and its log line.
    const stoppedBy = () =>
      current.stopping === "replaced"
        ? ({ status: "superseded" } as const)
        : current.stopping === "cancelled"
          ? ({ status: "failed", kind: "cancelled", message: SENTENCES.cancelled } as const)
          : current.stopping === "closing"
            ? ({ status: "failed", kind: "interrupted", message: SENTENCES.closed } as const)
            : undefined;
    const outcome: TriageOutcome = await runTriage(
      {
        store,
        paths,
        config,
        github: access,
        names: settingNames(this.#origin),
        providers: providerFor
          ? (providerName) => providerFor(providerName, { owner, name })
          : this.#options.providers,
        remote: this.#options.remote,
        tools: this.#options.tools,
        skillDir: this.#options.skillDir,
        now: this.#now,
      },
      {
        owner,
        name,
        number,
        runId: current.runId,
        signal: current.controller.signal,
        // Why the queue stopped it, in place of the run's own "stopped".
        stopped: stoppedBy,
        onProgress: (progress) => {
          switch (progress.phase) {
            case "reading":
            case "preparing":
              phase("preparing");
              break;
            case "analysing":
              phase("analysing");
              break;
            case "repairing":
              phase("repairing", progress.round);
              break;
            case "checking":
              phase("checking", current.round);
              break;
            case "storing":
              phase("storing");
              break;
          }
        },
      },
    );

    // As the run's row records it: a run the queue stopped ends as the queue says.
    const outside = outcome.status === "failed" ? stoppedBy() : undefined;
    const failed = outcome.status === "failed" && outside?.status !== "superseded";
    this.#log("run.finished", {
      run: current.runId,
      status: outside?.status ?? outcome.status,
      failureKind:
        !failed || outcome.status !== "failed" ? null : (outside?.kind ?? outcome.failure.kind),
      // Sift's own sentence; a validator's problems can quote the diff, so they are only counted.
      error:
        !failed || outcome.status !== "failed"
          ? null
          : (outside?.message ??
            (outcome.failure.kind === "invalid-output"
              ? "The triage was not valid after its repairs."
              : outcome.failure.message)),
      ms: outcome.durationMs,
      repairs: outcome.repairRounds,
      model: outcome.model,
      effort: outcome.effort,
      costUsd: outcome.usage?.costUsd ?? null,
      inputTokens: outcome.usage?.inputTokens ?? null,
      outputTokens: outcome.usage?.outputTokens ?? null,
      cacheReadTokens: outcome.usage?.cacheReadTokens ?? null,
      cacheWriteTokens: outcome.usage?.cacheWriteTokens ?? null,
    });
    // Where the day's money is limited, a run whose agent ran but reported no
    // cost is one the limit cannot count: the log says so.
    if (this.#options.limits && outcome.usage && outcome.usage.costUsd === null) {
      const without = outcome.usage.raw?.callsWithoutCredits;
      this.#log("run.cost_unknown", {
        run: current.runId,
        message: `${typeof without === "number" ? `${without} model call(s) of this run` : "This run"} reported no complete cost, so the run's cost is unknown and the day's money limit does not count it.`,
      });
    }
    if (outcome.status === "failed") {
      const kind = outcome.failure.kind;
      if (
        kind === "not-installed" ||
        kind === "too-old" ||
        kind === "not-signed-in" ||
        kind === "api-key"
      ) {
        this.#check = {
          result: {
            ok: false,
            version: null,
            account: null,
            message: outcome.failure.message,
            toolMessage: outcome.failure.toolMessage ?? null,
            checkedAt: this.#now().toISOString(),
          },
          at: Date.now(),
        };
      }
    }
    if (outcome.status === "superseded" && !current.stopping && !this.#closed) {
      // The head moved: the same request, for the new head.
      const pr = this.#db
        .select()
        .from(pullRequests)
        .where(eq(pullRequests.id, current.pullRequestId))
        .get();
      if (pr && pr.headSha === outcome.newHeadSha && pr.state === "open") {
        if (current.trigger === "asked" || this.#wanted(pr)) {
          this.#enqueue(pr, current.trigger, current.requestedBy);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // What the pages read

  #live = (): LiveRun | null => this.#current;

  /** Where a pull request stands with triage, with the running run's phase. */
  state(pullRequestId: number, headSha: string): TriageState {
    return triageState(this.#db, pullRequestId, headSha, this.#live);
  }

  /** The running run, then the queued ones in the order they will run. */
  queue(): QueuedRun[] {
    const db = this.#db;
    return db
      .select({ run: triageRuns, pr: pullRequests, repo: repos })
      .from(triageRuns)
      .innerJoin(pullRequests, eq(pullRequests.id, triageRuns.pullRequestId))
      .innerJoin(repos, eq(repos.id, pullRequests.repoId))
      .where(inArray(triageRuns.status, ["queued", "running"]))
      .orderBy(
        sql`${triageRuns.status} = 'queued'`,
        sql`${triageRuns.trigger} = 'automatic'`,
        asc(triageRuns.id),
      )
      .all()
      .map(({ run, pr, repo }) => ({
        repo: { owner: repo.owner, name: repo.name },
        number: pr.number,
        title: pr.title,
        run: toRun(db, run, this.#live),
      }));
  }

  /**
   * Whether the agent tool can run, from a check at most ten minutes old.
   * Null when runs are disabled.
   */
  async check(fresh = false): Promise<ProviderCheck | null> {
    if (this.disabled) return null;
    if (!fresh && this.#check && Date.now() - this.#check.at < CHECK_TTL_MS) {
      return this.#check.result;
    }
    this.#checking ??= this.#provider()
      .check()
      .then(
        (result): ProviderCheck =>
          result.ok
            ? {
                ok: true,
                version: result.version,
                account: result.account,
                message: null,
                toolMessage: null,
                checkedAt: this.#now().toISOString(),
              }
            : {
                ok: false,
                version: null,
                account: null,
                message: result.failure.message,
                toolMessage: result.failure.toolMessage ?? null,
                checkedAt: this.#now().toISOString(),
              },
        (error: unknown): ProviderCheck => ({
          ok: false,
          version: null,
          account: null,
          message: `Sift could not check the agent tool: ${error instanceof Error ? error.message : String(error)}`,
          toolMessage: null,
          checkedAt: this.#now().toISOString(),
        }),
      )
      .then((result) => {
        this.#check = { result, at: Date.now() };
        this.#log("agent.checked", {
          ok: result.ok,
          version: result.version,
          error: result.message,
        });
        return result;
      })
      .finally(() => {
        this.#checking = null;
      });
    return this.#checking;
  }

  /** The triage settings, where they are changed, and whether the tool can run. */
  async settings(fresh = false): Promise<SettingsResponse> {
    const { config } = this.#options;
    const origin = this.#origin;
    const agent = this.#provider();
    const env = origin.source === "environment";
    return {
      source: origin.source,
      configFile: origin.source === "file" ? origin.configFile : null,
      // The page shows the key of config.json, or the variable.
      names: env ? ENV_SETTING_NAMES : FILE_SETTING_KEYS,
      credential: agent.credential,
      provider: agent.name,
      providerLabel: agent.label,
      providerTested: agent.tested,
      model: config.agent.model ?? agent.defaultModel,
      modelIsDefault: config.agent.model === null,
      effort: config.agent.effort,
      autoTriage: config.triage.auto,
      timeoutMinutes: config.triage.timeoutMinutes,
      check: await this.check(fresh),
      triageDisabled: this.disabled,
      personal: null,
      agentTool: agent.toolMode !== "functions",
      spending: this.#options.limits ? spending(this.#db, this.#options.limits, this.#now()) : null,
    };
  }
}
