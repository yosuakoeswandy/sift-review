import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { annotate, runAnnotate } from "../src/index.ts";
import * as samples from "../../diff/test/samples.ts";

const SAMPLE = fileURLToPath(new URL("../../../fixtures/acme-shop-88/pr.diff", import.meta.url));
const SCRIPT = fileURLToPath(
  new URL("../../../skills/sift-pr-triage/scripts/annotate_diff.py", import.meta.url),
);
const PYTHON = process.env.SIFT_PYTHON ?? "python3";

describe("sift-annotate", () => {
  it("prints what the skill's script prints for the sample", () => {
    const python = execFileSync(PYTHON, ["-B", SCRIPT, SAMPLE], { encoding: "utf8" });
    expect(annotate(readFileSync(SAMPLE, "utf8"))).toBe(python);
  });

  it("prints only the files whose path contains the text given", () => {
    const text = annotate(readFileSync(SAMPLE, "utf8"), "totals");
    const files = text.split("\n").filter((line) => line.startsWith("=== "));
    expect(files).toEqual(["=== src/orders/totals.test.ts", "=== src/orders/totals.ts"]);
  });

  it("numbers lines that look like file headers as lines", () => {
    // The script reads "--- old comment" as a header; @sift/diff does not.
    const text = annotate(samples.LINES_LIKE_HEADERS);
    expect(text).toContain("  --- old comment");
    expect(text).toContain("  +-- new comment");
    expect(text.split("\n").filter((line) => line.startsWith("=== "))).toHaveLength(1);
  });

  it("lists files without lines with what they are", () => {
    expect(annotate(samples.MODE_CHANGE_ONLY)).toContain(
      "(mode 100644 to 100755, no lines changed)",
    );
    expect(annotate(samples.PURE_RENAME)).toMatch(
      /\(renamed from .+ without changes to its lines\)/,
    );
    expect(annotate(samples.BINARY_ADDED)).toContain("(binary file, added)");
    expect(annotate(samples.EMPTY_ADDED_FILE)).toContain("(added empty file)");
  });

  it("exits 2 without a diff and 1 for a file it cannot read", () => {
    const out: string[] = [];
    expect(runAnnotate([], (t) => out.push(t))).toBe(2);
    expect(runAnnotate(["/no/such/file.diff"], (t) => out.push(t))).toBe(1);
    expect(out.join("")).toMatch(/Usage: sift-annotate/);
  });
});
