import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { linesInRange, parseDiff, resolveRange } from "@sift/diff";
import { compress, formatSummary, runCli, validateTriage } from "../src/index.ts";
import * as samples from "../../diff/test/samples.ts";
import { BASES } from "./cases.ts";

const read = (name: string) =>
  readFileSync(new URL(`../../../fixtures/acme-shop-88/${name}`, import.meta.url), "utf8");
const diffText = read("pr.diff");
const sample = (): unknown => JSON.parse(read("sift-triage.json"));

function problems(triage: unknown, diff: string = diffText): string[] {
  const result = validateTriage(triage, diff);
  return result.ok ? [] : result.problems;
}

describe("validateTriage on the sample pull request", () => {
  it("accepts the sample triage and returns it typed, with its parsed diff", () => {
    const result = validateTriage(sample(), diffText);
    if (!result.ok) throw new Error(result.problems.join("\n"));
    expect(result.triage.pr.number).toBe(88);
    expect(result.diff.files).toHaveLength(11);
    expect(result.summary).toEqual({
      tier: "high",
      files: { "must-read": 2, "worth-a-look": 6, "skim-or-skip": 3 },
      decisions: 6,
      walkthrough: { flows: 2, steps: 7, supporting: 3 },
    });
    expect(formatSummary(result.summary)).toBe(
      "OK: tier high; files must-read=2 worth-a-look=6 skim-or-skip=3; 6 decision(s); " +
        "walkthrough 7 step(s) in 2 flow(s), 3 supporting group(s)",
    );
  });

  it("accepts an already parsed diff", () => {
    expect(validateTriage(sample(), parseDiff(diffText)).ok).toBe(true);
  });

  it("reports no walkthrough in the summary when there is none", () => {
    const triage = sample() as { walkthrough?: unknown };
    delete triage.walkthrough;
    const result = validateTriage(triage, diffText);
    if (!result.ok) throw new Error(result.problems.join("\n"));
    expect(result.summary.walkthrough).toBeNull();
    expect(formatSummary(result.summary)).toMatch(/; no walkthrough$/);
  });

  it("places every anchor, focus range and slice of the sample with resolveRange", () => {
    const result = validateTriage(sample(), diffText);
    if (!result.ok) throw new Error(result.problems.join("\n"));
    const { triage, diff } = result;
    const file = (path: string) => {
      const found = diff.files.find((candidate) => candidate.path === path);
      if (!found) throw new Error(`${path} is not in the diff`);
      return found;
    };
    const ranges = [
      ...triage.files.flatMap((entry) =>
        (entry.focus ?? []).map((focus) => ({ ...focus, path: entry.path })),
      ),
      ...triage.decisions.flatMap((decision) => decision.anchors),
      ...(triage.walkthrough?.flows ?? []).flatMap((flow) =>
        flow.steps.flatMap((step) => step.slices),
      ),
      ...(triage.walkthrough?.supporting ?? []).flatMap((group) => group.slices),
    ];
    expect(ranges.length).toBeGreaterThan(30);
    for (const range of ranges) {
      if (
        range.side === undefined ||
        range.startLine === undefined ||
        range.endLine === undefined
      ) {
        throw new Error("every range of the sample has a side and lines");
      }
      expect(resolveRange(file(range.path), range.side, range.startLine, range.endLine).ok).toBe(
        true,
      );
    }
  });

  it("covers every changed line of the sample exactly once outside repeats", () => {
    const result = validateTriage(sample(), diffText);
    if (!result.ok) throw new Error(result.problems.join("\n"));
    const { triage, diff } = result;
    const slices = [
      ...(triage.walkthrough?.flows ?? []).flatMap((flow) =>
        flow.steps.flatMap((step) => step.slices),
      ),
      ...(triage.walkthrough?.supporting ?? []).flatMap((group) => group.slices),
    ].filter((slice) => !("repeat" in slice && slice.repeat));
    let placed = 0;
    for (const slice of slices) {
      const target = diff.files.find((candidate) => candidate.path === slice.path);
      if (!target || !slice.side || !slice.startLine || !slice.endLine)
        throw new Error("bad slice");
      placed += linesInRange(target, slice.side, slice.startLine, slice.endLine).filter(
        (line) => line.kind !== "context",
      ).length;
    }
    // +107 and -7
    expect(placed).toBe(114);
  });
});

describe("validateTriage on input the reference validator cannot handle", () => {
  it("reports a value that is not an object", () => {
    for (const input of [null, [], "text", 5]) {
      expect(problems(input)).toEqual(["sift-triage.json must hold one JSON object"]);
    }
  });

  it("reports entries that are not objects instead of failing", () => {
    const triage = BASES.sample.triage();
    triage.files[0] = "docs/pricing.md";
    triage.decisions[5] = 5;
    triage.risk.reasons[0] = "risky";
    const found = problems(triage);
    expect(found).toContain("files[0] must be an object");
    expect(found).toContain("decisions[5] must be an object");
    expect(found).toContain("risk.reasons[0] must be an object");
    expect(found).toContain("files: docs/pricing.md is in the diff but has no entry");
  });

  it("reports wrong types the reference validator does not look at", () => {
    const triage = BASES.sample.triage();
    triage.risk.sensitiveAreas = [5];
    triage.risk.reasons[0].paths = "src/orders/totals.ts";
    triage.pr = "acme/shop#88";
    expect(problems(triage)).toEqual([
      "pr must be an object",
      "risk.reasons[0].paths must be a list of file paths",
      "risk.sensitiveAreas[0] must be a non-empty string",
    ]);
  });

  it("counts length in characters, not UTF-16 units", () => {
    const triage = BASES.sample.triage();
    triage.risk.headline = "🚀".repeat(110);
    expect(problems(triage)).toEqual([]);
    triage.risk.headline = "🚀".repeat(111);
    expect(problems(triage)).toEqual(["risk.headline is 111 characters; keep it under 110"]);
  });

  it("stays fast on absurd line ranges", () => {
    const triage = BASES.sample.triage();
    const huge = 9_000_000_000_000;
    triage.decisions[0].anchors[0].endLine = huge;
    triage.walkthrough.flows[0].steps[0].slices[0].endLine = huge;
    triage.files[7].focus[0].endLine = huge;
    const started = performance.now();
    const found = problems(triage);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(found.filter((problem) => problem.includes("are not in the diff"))).toHaveLength(3);
  });
});

describe("files with no lines that the reference validator does not see", () => {
  // The reference validator only registers a file at a "+++", "rename to" or
  // "Binary files" line, so it misses files whose diff has none of them.
  // See divergence.test.ts. Sift counts them as files in the diff.
  const base = BASES.special;

  it("requires an entry and a path-only slice for a mode-only change", () => {
    const diff = base.diff + samples.MODE_CHANGE_ONLY;
    expect(problems(base.triage(), diff)).toEqual([
      "files: scripts/deploy.sh is in the diff but has no entry",
      "walkthrough: scripts/deploy.sh has no slice; a file without diff lines still needs one slice naming its path",
    ]);
    const triage = base.triage();
    triage.files.push({
      path: "scripts/deploy.sh",
      attention: "skim-or-skip",
      category: "config",
      reason: "Made executable.",
    });
    triage.walkthrough.supporting[0].slices.push({ path: "scripts/deploy.sh" });
    expect(problems(triage, diff)).toEqual([]);
  });

  it("requires an entry for an empty new file", () => {
    const diff = base.diff + samples.EMPTY_ADDED_FILE;
    expect(problems(base.triage(), diff)).toContain(
      "files: src/empty.ts is in the diff but has no entry",
    );
  });
});

describe("compress", () => {
  it("joins runs of numbers", () => {
    expect(compress([7, 1, 2, 3])).toBe("1-3, 7");
    expect(compress([5])).toBe("5");
    expect(compress([])).toBe("");
  });
});

describe("runCli", () => {
  it("returns 2 and prints the usage for the wrong number of arguments", () => {
    const out: string[] = [];
    expect(runCli(["only-one"], (line) => out.push(line))).toBe(2);
    expect(out.join("\n")).toContain("Usage: sift-validate");
  });

  it("returns 1 for a diff that cannot be read", () => {
    const out: string[] = [];
    const triagePath = new URL("../../../fixtures/acme-shop-88/sift-triage.json", import.meta.url);
    expect(runCli([triagePath.pathname, "/nonexistent/pr.diff"], (line) => out.push(line))).toBe(1);
    expect(out[0]).toMatch(/^Cannot read \/nonexistent\/pr\.diff: /);
  });
});
