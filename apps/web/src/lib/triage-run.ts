// How a triage run is described on the pages.

import type { AgentProviderName, TriageRun, TriageState } from "@sift/api-types";
import { duration, plural } from "@/lib/format";

export const PROVIDER_LABELS: Record<AgentProviderName, string> = {
  claude: "Claude Code",
  copilot: "GitHub Copilot CLI",
  "claude-api": "Claude API",
  "copilot-sdk": "GitHub Copilot SDK",
};

/** What an active run is doing, for example "Waiting behind 2 other runs" or "Repairing, round 1 of 3". */
export function phaseText(run: TriageRun): string {
  const progress = run.progress;
  if (!progress) return run.status === "queued" ? "Waiting" : "Analyzing";
  switch (progress.phase) {
    case "waiting":
      return progress.ahead
        ? `Waiting behind ${plural(progress.ahead, "other run")}`
        : "Waiting to start";
    case "preparing":
      return "Preparing";
    case "analysing":
      return "Analyzing";
    case "checking":
      return "Checking the result";
    case "repairing":
      return progress.round ? `Repairing, round ${progress.round} of 3` : "Repairing";
    case "storing":
      return "Storing the triage";
  }
}

/** Time since the run started, or since it was queued while it waits. */
export function runElapsed(run: TriageRun, now: number): string {
  const since = Date.parse(run.startedAt ?? run.queuedAt);
  return duration(Math.max(0, Math.floor((now - since) / 1000)));
}

/** How many runs are before this one, in words; null when it is not waiting. */
export function queuePosition(run: TriageRun): string | null {
  if (run.progress?.phase !== "waiting") return null;
  const ahead = run.progress.ahead ?? 0;
  return ahead === 0
    ? "Next in the queue."
    : `${plural(ahead, "run")} before this one in the queue.`;
}

export type TriageAction = "start" | "retry" | "again" | null;

/**
 * What the person can ask for when no run is active: a first run, another
 * try after a failure, or a run of a triaged head again.
 */
export function triageAction(state: TriageState): TriageAction {
  if (state.activeRun) return null;
  const failed = state.lastRun?.status === "failed";
  if (failed && state.lastRun?.failureKind !== "cancelled") return "retry";
  if (!state.summary) return "start";
  return "again";
}
