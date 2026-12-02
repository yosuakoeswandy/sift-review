import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  findFile,
  hasLines,
  linesInRange,
  parseDiff,
  resolveRange,
  visibleLineNumbers,
  type DiffFile,
  type DiffLine,
  type DiffSide,
} from "../src/index.ts";
import * as samples from "./samples.ts";

const fixture = parseDiff(
  readFileSync(new URL("../../../fixtures/acme-shop-88/pr.diff", import.meta.url), "utf8"),
);

function file(text: string): DiffFile {
  return parseDiff(text).files[0] as DiffFile;
}

/** Lines as "+12" (added, new line 12), "-7" (removed, old line 7), " 3" (context, new line 3). */
function show(lines: DiffLine[]): string[] {
  return lines.map((line) => {
    if (line.kind === "add") return `+${line.newLine}`;
    if (line.kind === "del") return `-${line.oldLine}`;
    return ` ${line.newLine}`;
  });
}

function resolved(target: DiffFile, side: DiffSide, start: number, end: number): string[] {
  const result = resolveRange(target, side, start, end);
  if (!result.ok) throw new Error(result.message);
  return show(result.lines);
}

describe("resolveRange on the sample pull request", () => {
  const totals = findFile(fixture, "src/orders/totals.ts") as DiffFile;
  const row = findFile(fixture, "src/checkout/ShippingRow.tsx") as DiffFile;

  it("returns added and context lines of a RIGHT range in diff order", () => {
    expect(resolved(totals, "RIGHT", 36, 41)).toEqual(["+36", "+37", "+38", "+39", "+40", "+41"]);
    expect(resolved(totals, "RIGHT", 15, 20)).toEqual([" 15", " 16", " 17", "+18", "+19", "+20"]);
  });

  it("includes a removed line with the new-side line that follows it", () => {
    // Old line 37 is replaced by new lines 55 and 56.
    expect(resolved(totals, "RIGHT", 55, 55)).toEqual(["-37", "+55"]);
    expect(resolved(totals, "RIGHT", 56, 56)).toEqual(["+56"]);
    expect(resolved(totals, "RIGHT", 54, 54)).toEqual([" 54"]);
    expect(resolved(totals, "RIGHT", 52, 58)).toEqual([
      " 52",
      " 53",
      " 54",
      "-37",
      "+55",
      "+56",
      " 57",
      " 58",
    ]);
  });

  it("includes a run of removed lines together", () => {
    // Old lines 15 and 16 are replaced by new lines 16 and 17.
    expect(resolved(row, "RIGHT", 16, 17)).toEqual(["-15", "-16", "+16", "+17"]);
    expect(resolved(row, "RIGHT", 17, 17)).toEqual(["+17"]);
  });

  it("returns old-side lines for a LEFT range", () => {
    expect(resolved(totals, "LEFT", 36, 38)).toEqual([" 54", "-37", " 57"]);
    expect(resolved(row, "LEFT", 15, 16)).toEqual(["-15", "-16"]);
  });

  it("names the first line that is not visible", () => {
    // Hunks show new lines 52..59 and 61..67; line 60 is between them.
    const result = resolveRange(totals, "RIGHT", 58, 62);
    expect(result).toMatchObject({ ok: false, reason: "not-visible", line: 60, missing: [60] });
    if (!result.ok) expect(result.message).toContain("RIGHT line 60 of src/orders/totals.ts");
  });

  it("reads a LEFT range in old line numbers", () => {
    // The one hunk of this file shows old lines 1..12 and new lines 1..17.
    const flags = findFile(fixture, "src/config/flags.ts") as DiffFile;
    expect(resolveRange(flags, "RIGHT", 13, 13)).toMatchObject({ ok: true });
    expect(resolveRange(flags, "LEFT", 4, 4)).toMatchObject({ ok: true });
    expect(resolveRange(flags, "LEFT", 13, 13)).toMatchObject({ ok: false, line: 13 });
  });

  it("lists at most a few missing lines of a huge range and returns quickly", () => {
    const started = performance.now();
    const result = resolveRange(totals, "RIGHT", 1, 2_000_000_000);
    expect(result.ok).toBe(false);
    // Hunks show new lines 1..4, 6..13, 15..23 and 33..50 at the top of the file.
    if (!result.ok) expect(result.missing).toEqual([5, 14, 24, 25, 26, 27, 28]);
    expect(performance.now() - started).toBeLessThan(500);
  });

  it("rejects ranges that are not whole numbers in order", () => {
    for (const [start, end] of [
      [0, 3],
      [5, 4],
      [1.5, 2],
      [1, Number.NaN],
    ] as const) {
      expect(resolveRange(totals, "RIGHT", start, end)).toMatchObject({
        ok: false,
        reason: "invalid-range",
        line: null,
      });
    }
  });
});

describe("resolveRange special cases", () => {
  it("removal that ends a hunk travels with the last new-side line before it", () => {
    const keep = file(samples.REMOVAL_ENDS_HUNK);
    expect(resolved(keep, "RIGHT", 6, 6)).toEqual([" 6", "-7", "-8"]);
    expect(resolved(keep, "RIGHT", 5, 5)).toEqual([" 5"]);
    expect(resolved(keep, "RIGHT", 2, 2)).toEqual(["-2", "+2"]);
    expect(resolved(keep, "RIGHT", 1, 6)).toEqual([
      " 1",
      "-2",
      "+2",
      " 3",
      " 4",
      " 5",
      " 6",
      "-7",
      "-8",
    ]);
  });

  it("deleted file: only a LEFT range reaches its lines", () => {
    const legacy = file(samples.DELETED_FILE);
    expect(resolved(legacy, "LEFT", 1, 3)).toEqual(["-1", "-2", "-3"]);
    expect(resolveRange(legacy, "RIGHT", 1, 1)).toMatchObject({ ok: false, line: 1 });
    expect(linesInRange(legacy, "RIGHT", 1, 100)).toEqual([]);
  });

  it("added file", () => {
    const added = file(samples.ADDED_FILE);
    expect(resolved(added, "RIGHT", 1, 1)).toEqual(["+1"]);
    expect(resolveRange(added, "LEFT", 1, 1)).toMatchObject({ ok: false, line: 1 });
  });

  it("a range cannot bridge the gap between two hunks", () => {
    const steps = file(samples.TWO_HUNKS);
    expect(resolved(steps, "RIGHT", 1, 4)).toEqual([" 1", "+2", " 3", " 4"]);
    expect(resolved(steps, "RIGHT", 11, 12)).toEqual([" 11", "-11", " 12"]);
    expect(resolveRange(steps, "RIGHT", 4, 11)).toMatchObject({
      ok: false,
      line: 5,
      missing: [5, 6, 7, 8, 9, 10],
    });
  });

  it("files with no lines resolve nothing", () => {
    for (const text of [samples.PURE_RENAME, samples.BINARY_ADDED, samples.MODE_CHANGE_ONLY]) {
      const target = file(text);
      expect(hasLines(target)).toBe(false);
      expect(resolveRange(target, "RIGHT", 1, 1)).toMatchObject({ ok: false, line: 1 });
    }
    expect(hasLines(file(samples.ADDED_FILE))).toBe(true);
  });

  it("lines that look like headers resolve like any other line", () => {
    const query = file(samples.LINES_LIKE_HEADERS);
    expect(resolved(query, "RIGHT", 1, 3)).toEqual(["-1", " 1", "-3", "+2", "+3"]);
  });
});

describe("visibleLineNumbers", () => {
  it("lists context plus added lines on RIGHT and context plus removed lines on LEFT", () => {
    const keep = file(samples.REMOVAL_ENDS_HUNK);
    expect([...visibleLineNumbers(keep, "RIGHT")]).toEqual([1, 2, 3, 4, 5, 6]);
    expect([...visibleLineNumbers(keep, "LEFT")]).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });
});
