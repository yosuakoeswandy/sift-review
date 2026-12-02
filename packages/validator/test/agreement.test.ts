// The agreement test: the TypeScript validator and the reference validator
// (skills/sift-pr-triage/scripts/validate_triage.py) must report the same
// problems for every case in cases.ts. Needs python3 on the PATH.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { validateTriage } from "../src/index.ts";
import { BASES, CASES, REFERENCE_CHECKS, VALID, type BaseName, type Case } from "./cases.ts";
import { PYTHON_VALIDATOR, runPythonValidator } from "./python.ts";

const sorted = (problems: string[]) => [...new Set(problems)].sort();

function build(testCase: Case): { triage: unknown; diff: string } {
  const base = BASES[testCase.base];
  const triage: unknown = base.triage();
  testCase.mutate(triage);
  return { triage, diff: base.diff };
}

function problemsOf(testCase: Case): string[] {
  const { triage, diff } = build(testCase);
  const result = validateTriage(triage, diff);
  return result.ok ? [] : result.problems;
}

describe("agreement with the reference validator", () => {
  it.each(CASES.map((testCase) => [testCase.name, testCase] as const))("%s", (_name, testCase) => {
    const { triage, diff } = build(testCase);
    const reference = runPythonValidator(triage, diff);
    const result = validateTriage(triage, diff);
    const problems = result.ok ? [] : result.problems;

    expect(sorted(problems)).toEqual(sorted(reference.problems));
    if (testCase.expect === VALID) {
      expect(reference.exitCode).toBe(0);
      expect(result.ok).toBe(true);
    } else {
      expect(reference.exitCode).toBe(1);
      expect(problems.filter((problem) => testCase.expect.test(problem))).not.toEqual([]);
    }
  });

  it("has unique case names", () => {
    const names = CASES.map((testCase) => testCase.name);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe("coverage of the reference validator's checks", () => {
  const source = readFileSync(PYTHON_VALIDATOR, "utf8");

  it("lists one pattern per err() call in the script", () => {
    // If this fails the script gained or lost a check: update REFERENCE_CHECKS
    // in cases.ts, port the change to src/validate.ts, and add a case for it.
    const calls = source.match(/\berr\(/g) ?? [];
    expect(REFERENCE_CHECKS).toHaveLength(calls.length);
  });

  it("breaks every check with at least one case", () => {
    const reported = CASES.flatMap(problemsOf);
    const never = REFERENCE_CHECKS.filter(
      (check) => !reported.some((problem) => check.test(problem)),
    );
    expect(never).toEqual([]);
  });
});

describe("the sift-validate command against the reference command", () => {
  const bin = fileURLToPath(new URL("../bin/sift-validate.js", import.meta.url));

  function both(triage: unknown, diff: string) {
    const dir = mkdtempSync(join(tmpdir(), "sift-validate-"));
    try {
      const triagePath = join(dir, "sift-triage.json");
      const diffPath = join(dir, "pr.diff");
      writeFileSync(triagePath, JSON.stringify(triage));
      writeFileSync(diffPath, diff);
      const ours = spawnSync(process.execPath, [bin, triagePath, diffPath], { encoding: "utf8" });
      return { ours, reference: runPythonValidator(triage, diff) };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it.each(Object.keys(BASES) as BaseName[])(
    "prints the same line for the valid %s base",
    (name) => {
      const { ours, reference } = both(BASES[name].triage(), BASES[name].diff);
      expect(ours.stderr).toBe("");
      expect(ours.stdout).toBe(reference.stdout);
      expect(ours.stdout).toMatch(/^OK: tier /);
      expect([ours.status, reference.exitCode]).toEqual([0, 0]);
    },
  );

  it("prints the same problems and exits 1 for an invalid triage", () => {
    const triage = BASES.sample.triage();
    triage.risk.tier = "critical";
    triage.files.pop();
    const { ours, reference } = both(triage, BASES.sample.diff);
    expect([ours.status, reference.exitCode]).toEqual([1, 1]);
    expect(ours.stdout.split("\n")[0]).toBe("2 problem(s):");
    expect(ours.stdout.split("\n").sort()).toEqual(reference.stdout.split("\n").sort());
  });

  it("exits 2 and prints the usage without two arguments", () => {
    const ours = spawnSync(process.execPath, [bin], { encoding: "utf8" });
    const reference = spawnSync("python3", [PYTHON_VALIDATOR], { encoding: "utf8" });
    expect([ours.status, reference.status]).toEqual([2, 2]);
    expect(ours.stdout).toContain("Usage: sift-validate <sift-triage.json> <pr.diff>");
  });

  it("exits 1 when the triage is not JSON", () => {
    const dir = mkdtempSync(join(tmpdir(), "sift-validate-"));
    try {
      const triagePath = join(dir, "sift-triage.json");
      writeFileSync(triagePath, "{ not json");
      const ours = spawnSync(process.execPath, [bin, triagePath, triagePath], { encoding: "utf8" });
      const reference = spawnSync("python3", [PYTHON_VALIDATOR, triagePath, triagePath], {
        encoding: "utf8",
      });
      expect([ours.status, reference.status]).toEqual([1, 1]);
      expect(ours.stdout).toMatch(/^Cannot read .+sift-triage\.json as JSON: /);
      expect(reference.stdout).toMatch(/^Cannot read .+sift-triage\.json as JSON: /);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
