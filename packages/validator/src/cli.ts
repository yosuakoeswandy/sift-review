// The sift-validate command. Same output and exit codes as
// skills/sift-pr-triage/scripts/validate_triage.py.

import { readFileSync } from "node:fs";
import { formatSummary, validateTriage } from "./validate.ts";

export const USAGE = `Validate a sift-triage.json file against the PR diff it describes.

Usage: sift-validate <sift-triage.json> <pr.diff>

Checks the shape of the JSON, that every changed file is classified exactly
once, and that every cited line range is visible in the diff (the UI can only
draw markers on lines that appear in a hunk). If the file has a walkthrough,
also checks that every changed line is placed in exactly one slice, that
repeats and connectors are real, and that slice attention agrees with file
attention. Exits 1 and lists every problem if anything is wrong.`;

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Run the command.
 * @param args the arguments after the command name
 * @param print receives each line of output
 * @returns the exit code: 0 valid, 1 problems found or unreadable input, 2 wrong usage
 */
export function run(args: string[], print: (line: string) => void = console.log): number {
  const [triagePath, diffPath] = args;
  if (args.length !== 2 || triagePath === undefined || diffPath === undefined) {
    print(USAGE);
    return 2;
  }
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(triagePath, "utf8"));
  } catch (error) {
    print(`Cannot read ${triagePath} as JSON: ${reason(error)}`);
    return 1;
  }
  let diffText: string;
  try {
    diffText = readFileSync(diffPath, "utf8");
  } catch (error) {
    print(`Cannot read ${diffPath}: ${reason(error)}`);
    return 1;
  }

  const result = validateTriage(data, diffText);
  if (!result.ok) {
    print(`${result.problems.length} problem(s):`);
    for (const problem of result.problems) print(` - ${problem}`);
    return 1;
  }
  print(formatSummary(result.summary));
  return 0;
}
