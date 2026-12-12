// Sample mode: Sift without a token and without GitHub. GitHub is the stand-in
// of sample-github.ts; the database is seeded with what Sift would have stored.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Attention, Triage, TriageRunStatus } from "@sift/api-types";
import { eq } from "drizzle-orm";
import type { Db } from "./db/open.ts";
import { decisionResponses, diffs, reviewMarks, triageRuns, triages } from "./db/schema.ts";
import { TokenAccess, type GitHubAccess } from "./github-access.ts";
import { dataPaths, resolveDataDir } from "./paths.ts";
import { saveSnapshot, type PullRequestRow } from "./pull-request-store.ts";
import {
  createSampleClient,
  readSample,
  SAMPLE_HEAD,
  sampleDiff,
  SAMPLE_PULL_REQUESTS,
  SAMPLE_VIEWER,
  samplePullRequest,
  type SampleState,
} from "./sample-github.ts";
import { unusualTriage } from "./sample-unusual.ts";
import { start, StartError, type Running, type StartOptions } from "./start.ts";

/** Marks a data directory that sample mode made. */
const MARKER = "sample-data";

export interface SampleOptions extends Pick<
  StartOptions,
  "port" | "webDir" | "poll" | "settings" | "hostname" | "publicUrl" | "log"
> {
  /** Keep the data here. Without it, the data goes to a folder that is removed at the end. */
  dataDir?: string;
}

/** Start Sift on sample data. Looks for no token and makes no request. */
export async function startSample(options: SampleOptions = {}): Promise<Running> {
  // Not SIFT_DATA_DIR: that is where the person's own data is.
  const keep = options.dataDir !== undefined && options.dataDir !== "";
  const dataDir = keep
    ? resolveDataDir(options.dataDir)
    : mkdtempSync(join(tmpdir(), "sift-sample-"));
  const removeTemporary = () => {
    if (!keep) rmSync(dataDir, { recursive: true, force: true });
  };

  try {
    markAsSample(dataDir);
    const running = await start({
      ...options,
      dataDir,
      sample: true,
      access: sampleAccess(),
      prepare: (store) => seedSample(store.db),
    });
    return {
      ...running,
      close: async () => {
        await running.close();
        removeTemporary();
      },
    };
  } catch (error) {
    removeTemporary();
    throw error;
  }
}

/** The stand-in for GitHub, with a made-up token. */
export function sampleAccess(): GitHubAccess {
  const client = createSampleClient();
  return new TokenAccess({
    findToken: () => Promise.resolve({ token: "sample", source: "gh" }),
    createClient: () => client,
  });
}

/** Keeps made-up rows out of a directory with a person's own data. */
function markAsSample(dataDir: string): void {
  const marker = join(dataDir, MARKER);
  if (existsSync(dataPaths(dataDir).databaseFile) && !existsSync(marker)) {
    throw new StartError(
      `${dataDir} holds data that is not sample data. Name another folder with --data-dir, or none.`,
    );
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  writeFileSync(marker, "Made by sift --sample. Everything in this folder is made up.\n");
}

const AGENT = { provider: "claude", model: "claude-opus-5-5", effort: "medium" } as const;
const at = (time: string) => new Date(`2026-11-24T${time}Z`);

/** What Sift would have stored. A pull request that already has something stored keeps it. */
export function seedSample(db: Db): void {
  for (const sample of SAMPLE_PULL_REQUESTS) {
    const pr = saveSnapshot(db, samplePullRequest(sample).snapshot, new Date());
    const known = db.select().from(triageRuns).where(eq(triageRuns.pullRequestId, pr.id)).get();
    if (!known) seedTriage(db, sample.state, pr);
  }
}

function seedTriage(db: Db, state: SampleState, pr: PullRequestRow): void {
  const run = (status: TriageRunStatus, headSha: string, error: string | null = null) =>
    db
      .insert(triageRuns)
      .values({
        ...AGENT,
        pullRequestId: pr.id,
        headSha,
        status,
        error,
        requestedBy: SAMPLE_VIEWER,
        queuedAt: at("15:53:00"),
        startedAt: at("15:53:01"),
        finishedAt: status === "running" ? null : at("15:54:36"),
      })
      .returning()
      .get();

  const triage = (file: string, change = (written: Triage) => written) => {
    const accepted = change(JSON.parse(readSample(file)) as Triage);
    const { schemaVersion, risk, files, decisions, walkthrough } = accepted;
    const { headSha } = accepted.pr;
    const content = JSON.stringify(accepted);
    const count = (level: Attention) => files.filter((f) => f.attention === level).length;
    const diff = db
      .insert(diffs)
      .values({ pullRequestId: pr.id, headSha, content: sampleDiff(headSha) })
      .returning()
      .get();
    return db
      .insert(triages)
      .values({
        pullRequestId: pr.id,
        headSha,
        runId: run("succeeded", headSha).id,
        diffId: diff.id,
        schemaVersion,
        content,
        tier: risk.tier,
        headline: risk.headline,
        filesMustRead: count("must-read"),
        filesWorthALook: count("worth-a-look"),
        filesSkimOrSkip: count("skim-or-skip"),
        decisionCount: decisions.length,
        hasWalkthrough: walkthrough !== undefined,
        createdAt: at("15:54:36"),
      })
      .returning()
      .get().id;
  };

  switch (state) {
    case "triaged": {
      const triageId = triage("sift-triage.json");
      db.insert(decisionResponses)
        .values({
          pullRequestId: pr.id,
          headSha: SAMPLE_HEAD,
          triageId,
          decisionId: "d1",
          role: "reviewer",
          answer: "agree",
          userLogin: SAMPLE_VIEWER,
        })
        .run();
      db.insert(reviewMarks)
        .values({
          pullRequestId: pr.id,
          userLogin: SAMPLE_VIEWER,
          viewedStepsTriageId: triageId,
          viewedSteps: ["s1"],
        })
        .run();
      break;
    }
    case "triaged-by-agent":
      triage("sift-triage.agent.json");
      break;
    case "unusual":
      triage("sift-triage.json", unusualTriage);
      break;
    case "stale":
      triage("sift-triage.json");
      break;
    case "analyzing":
      run("running", pr.headSha);
      break;
    case "failed":
      run(
        "failed",
        pr.headSha,
        "The agent was stopped after 20 minutes, before it had written a triage.",
      );
      break;
    case "never-triaged":
      break;
  }
}
