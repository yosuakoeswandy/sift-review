// Sift's verdict on a triage file: the validator against Sift's own copy of
// the diff, and whether the file names this pull request and head. The run
// uses it to accept or repair a triage; the agent's validate tool gives the
// same answer.

import { existsSync, lstatSync, readFileSync } from "node:fs";
import type { Triage } from "@sift/api-types";
import { validateTriage, type ValidationSummary } from "@sift/validator";

export interface TriageTarget {
  owner: string;
  name: string;
  number: number;
}

/** Problems with the output file, or the accepted triage. */
export function checkOutput(
  file: string,
  diffText: string,
  target: TriageTarget,
  headSha: string,
): { ok: true; triage: Triage; summary: ValidationSummary } | { ok: false; problems: string[] } {
  if (!existsSync(file)) return { ok: false, problems: [`${file} was not written.`] };
  if (!lstatSync(file).isFile()) {
    return { ok: false, problems: [`${file} must be a plain file, written with the Write tool.`] };
  }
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
