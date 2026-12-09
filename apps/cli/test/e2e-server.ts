// Sift for the end-to-end tests of triage runs: the sample pull requests, but
// not in sample mode, so the queue runs. The agent is the fake provider and
// git fetches from the sample repository. No token, no network, no agent tool.
//
//   node apps/cli/test/e2e-server.ts --port 7441 [--limit-runs 1]
//
// --limit-runs: at most this many runs a day, as a deployment's limit.
//
// What each pull request's runs do:
//   89 (triaged): a run asked for writes the triage again after two seconds.
//   90 (never triaged): opening it starts a run that writes a triage after a few seconds.
//   92 (its run was left running): the next run runs until it is cancelled; later ones succeed.
//   93 (failed): the next run fails at the usage limit; later ones succeed.

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { FakeRound } from "@sift/agent";
import { sampleAccess, seedSample } from "../src/sample.ts";
import { start } from "../src/start.ts";
import { fakeAgentByPullRequest, fileRemote, sampleSource, writesTriage } from "./fake-agent.ts";

const { values } = parseArgs({
  options: { port: { type: "string", default: "7441" }, "limit-runs": { type: "string" } },
});

const after = (ms: number): FakeRound => ({
  ...writesTriage,
  onStart: () => new Promise((resolve) => setTimeout(resolve, ms)),
});

const SCRIPTS: Record<number, FakeRound[]> = {
  89: [after(2000)],
  90: [after(3000)],
  92: [{ hang: true }, after(1500)],
  93: [
    {
      onStart: () => new Promise((resolve) => setTimeout(resolve, 1000)),
      failure: {
        kind: "usage-limit",
        message: "Claude Code reached its usage limit. It resets at 18:00; try again after that.",
        resetsAt: "2026-12-02T18:00:00Z",
      },
    },
    after(1500),
  ],
};

const dir = realpathSync(mkdtempSync(join(tmpdir(), "sift-e2e-")));
sampleSource(dir, [88, 89, 90, 92, 93]);

// One agent for every run: it counts each pull request's sessions.
const agent = fakeAgentByPullRequest((number, before) => {
  const rounds = SCRIPTS[number] ?? [writesTriage];
  return { rounds: [rounds[Math.min(before, rounds.length - 1)] ?? writesTriage] };
});

const running = await start({
  dataDir: join(dir, "data"),
  port: Number(values.port),
  access: sampleAccess(),
  prepare: (store) => seedSample(store.db),
  triage: {
    providers: () => agent,
    remote: fileRemote(dir),
    ...(values["limit-runs"]
      ? {
          limits: {
            runsPerDay: Number(values["limit-runs"]),
            runsPerPersonPerDay: null,
            usdPerDay: null,
          },
        }
      : {}),
  },
});
console.warn(`Sift with a fake agent at ${running.url}; data in ${dir}`);

const stop = () => {
  void running.close().finally(() => {
    rmSync(dir, { recursive: true, force: true });
    process.exit(0);
  });
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
