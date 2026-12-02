import { describe, expect, it } from "vitest";
import { phaseText, queuePosition, runElapsed, triageAction } from "@/lib/triage-run";
import { runOf, stateOf, SUMMARY } from "./pr-fixture";

const at = (phase: string, extra = {}) =>
  runOf({
    progress: { phase, ahead: null, round: null, phaseSince: "2026-11-24T15:53:00Z", ...extra },
  } as Parameters<typeof runOf>[0]);

describe("an active run", () => {
  it("says what it is doing", () => {
    expect(phaseText(at("waiting", { ahead: 2 }))).toBe("Waiting behind 2 other runs");
    expect(phaseText(at("waiting", { ahead: 0 }))).toBe("Waiting to start");
    expect(phaseText(at("preparing"))).toBe("Preparing");
    expect(phaseText(at("analysing"))).toBe("Analyzing");
    expect(phaseText(at("repairing", { round: 2 }))).toBe("Repairing, round 2 of 3");
    expect(phaseText(runOf({ progress: null }))).toBe("Analyzing");
  });

  it("says its place in the queue while it waits", () => {
    expect(queuePosition(at("waiting", { ahead: 1 }))).toBe("1 run before this one in the queue.");
    expect(queuePosition(at("waiting", { ahead: 0 }))).toBe("Next in the queue.");
    expect(queuePosition(at("analysing"))).toBeNull();
  });

  it("counts from its start, or from when it was queued", () => {
    const start = Date.parse("2026-11-24T15:53:00Z");
    expect(runElapsed(runOf({ startedAt: null }), start + 72_000)).toBe("1m 12s");
    expect(runElapsed(runOf({ startedAt: "2026-11-24T15:54:00Z" }), start + 72_000)).toBe("12s");
  });
});

describe("what the person can ask for", () => {
  const failed = runOf({ status: "failed", failureKind: "git", error: "No." });
  it.each([
    ["never triaged", stateOf(), "start"],
    ["running", stateOf({ activeRun: runOf() }), null],
    ["failed", stateOf({ lastRun: failed }), "retry"],
    ["cancelled", stateOf({ lastRun: { ...failed, failureKind: "cancelled" } }), "start"],
    ["triaged", stateOf({ summary: SUMMARY }), "again"],
    [
      "stale, and its run failed",
      stateOf({ summary: SUMMARY, stale: true, lastRun: failed }),
      "retry",
    ],
  ])("%s", (_name, state, action) => {
    expect(triageAction(state)).toBe(action);
  });
});
