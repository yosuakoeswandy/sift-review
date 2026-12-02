// Runs the reference validator, skills/sift-pr-triage/scripts/validate_triage.py.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const PYTHON_VALIDATOR = fileURLToPath(
  new URL("../../../skills/sift-pr-triage/scripts/validate_triage.py", import.meta.url),
);

/** Set SIFT_PYTHON to use an interpreter other than python3. */
const PYTHON = process.env.SIFT_PYTHON ?? "python3";

export interface PythonResult {
  exitCode: number | null;
  stdout: string;
  /** The lines after "N problem(s):", without their " - " prefix. */
  problems: string[];
}

export function runPythonValidator(triage: unknown, diffText: string): PythonResult {
  const dir = mkdtempSync(join(tmpdir(), "sift-agreement-"));
  try {
    const triagePath = join(dir, "sift-triage.json");
    const diffPath = join(dir, "pr.diff");
    writeFileSync(triagePath, JSON.stringify(triage, null, 2));
    writeFileSync(diffPath, diffText);
    const result = spawnSync(PYTHON, [PYTHON_VALIDATOR, triagePath, diffPath], {
      encoding: "utf8",
    });
    if (result.error) {
      throw new Error(
        `Could not start ${PYTHON}: ${result.error.message}. The agreement test needs Python 3.`,
      );
    }
    if (result.stderr.includes("Traceback")) {
      throw new Error(`The reference validator crashed on this input:\n${result.stderr}`);
    }
    const problems = result.stdout
      .split("\n")
      .filter((line) => line.startsWith(" - "))
      .map((line) => line.slice(3));
    return { exitCode: result.status, stdout: result.stdout, problems };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
