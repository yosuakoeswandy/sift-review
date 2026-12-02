// Inputs on which the TypeScript validator deliberately differs from the
// reference validator, because the reference validator misreads the diff.
// Each test states what Sift does and pins what the script does today.
//
// If one of the "reference validator" expectations starts failing, the script
// was fixed: move the case into cases.ts so the agreement test covers it.

import { describe, expect, it } from "vitest";
import { parseDiff } from "@sift/diff";
import { validateTriage } from "../src/index.ts";
import * as samples from "../../diff/test/samples.ts";
import { runPythonValidator } from "./python.ts";

function triageFor(path: string) {
  return {
    schemaVersion: 1,
    pr: {
      repo: "acme/shop",
      number: 92,
      title: "Sample",
      headSha: "2".repeat(40),
      baseRef: "main",
    },
    risk: {
      tier: "low",
      headline: "A small change to one file.",
      reasons: [
        { text: "One file changes.", direction: "lowers" },
        { text: "Nothing else is touched.", direction: "lowers" },
      ],
      sensitiveAreas: [],
    },
    files: [{ path, attention: "skim-or-skip", category: "docs", reason: "A small change." }],
    decisions: [],
  };
}

describe("known differences from the reference validator", () => {
  it("a file whose only change is its mode is a file in the diff", () => {
    const triage = triageFor("scripts/deploy.sh");
    expect(parseDiff(samples.MODE_CHANGE_ONLY).files.map((file) => file.path)).toEqual([
      "scripts/deploy.sh",
    ]);
    expect(validateTriage(triage, samples.MODE_CHANGE_ONLY).ok).toBe(true);

    // The script finds no file at all, because the diff has no "+++" line.
    expect(runPythonValidator(triage, samples.MODE_CHANGE_ONLY).problems).toEqual([
      "files[0]: scripts/deploy.sh is not a file in the diff",
    ]);
  });

  it("an empty new file is a file in the diff", () => {
    const triage = triageFor("src/empty.ts");
    expect(validateTriage(triage, samples.EMPTY_ADDED_FILE).ok).toBe(true);

    expect(runPythonValidator(triage, samples.EMPTY_ADDED_FILE).problems).toEqual([
      "files[0]: src/empty.ts is not a file in the diff",
    ]);
  });

  it("a changed line that starts with '-- ' or '++ ' is a line, not a file header", () => {
    const triage = triageFor("docs/query.sql");
    expect(validateTriage(triage, samples.LINES_LIKE_HEADERS).ok).toBe(true);

    // The script reads "+++ marker two" as the start of a file named "marker two".
    expect(runPythonValidator(triage, samples.LINES_LIKE_HEADERS).problems).toEqual([
      "files: marker two is in the diff but has no entry",
    ]);
  });

  it("a path that git printed in quotes is unquoted", () => {
    const triage = triageFor("docs/café.md");
    expect(validateTriage(triage, samples.QUOTED_PATH).ok).toBe(true);

    // The script keeps the quotes, the prefix and the escapes as the file's name.
    const reference = runPythonValidator(triage, samples.QUOTED_PATH).problems;
    expect(reference).toContain("files[0]: docs/café.md is not a file in the diff");
    expect(reference).toHaveLength(2);
  });
});
