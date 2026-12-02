import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { allLines, findFile, parseDiff, unquotePath, type DiffFile } from "../src/index.ts";
import * as samples from "./samples.ts";

const FIXTURE = new URL("../../../fixtures/acme-shop-88/pr.diff", import.meta.url);
const fixtureText = readFileSync(FIXTURE, "utf8");

function only(text: string): DiffFile {
  const { files } = parseDiff(text);
  expect(files).toHaveLength(1);
  return files[0] as DiffFile;
}

/** "+a" for added, "-b" for removed, " c" for context: the hunk body as the diff prints it. */
function body(file: DiffFile): string[] {
  const marker = { add: "+", del: "-", context: " " } as const;
  return allLines(file).map((line) => marker[line.kind] + line.text);
}

describe("parseDiff on the sample pull request", () => {
  const diff = parseDiff(fixtureText);

  it("finds the 11 files in diff order", () => {
    expect(diff.files.map((file) => file.path)).toEqual([
      "docs/pricing.md",
      "locales/de.json",
      "locales/en.json",
      "locales/fr.json",
      "src/checkout/CheckoutPage.tsx",
      "src/checkout/FreeShippingBanner.tsx",
      "src/checkout/ShippingRow.tsx",
      "src/config/flags.ts",
      "src/invoices/renderInvoice.ts",
      "src/orders/totals.test.ts",
      "src/orders/totals.ts",
    ]);
  });

  it("counts +107 and -7", () => {
    const additions = diff.files.reduce((sum, file) => sum + file.additions, 0);
    const deletions = diff.files.reduce((sum, file) => sum + file.deletions, 0);
    expect([additions, deletions]).toEqual([107, 7]);
  });

  it("marks the one new file as added and the rest as modified", () => {
    const statuses = Object.fromEntries(diff.files.map((file) => [file.path, file.status]));
    expect(statuses["src/checkout/FreeShippingBanner.tsx"]).toBe("added");
    expect(Object.values(statuses).filter((status) => status === "modified")).toHaveLength(10);
    for (const file of diff.files) {
      expect(file.binary).toBe(false);
      expect(file.oldPath).toBeNull();
      expect(file.newMode).toBe("100644");
    }
  });

  it("gives every hunk as many lines on each side as its header says", () => {
    for (const file of diff.files) {
      for (const hunk of file.hunks) {
        const oldCount = hunk.lines.filter((line) => line.oldLine !== null).length;
        const newCount = hunk.lines.filter((line) => line.newLine !== null).length;
        expect([oldCount, newCount]).toEqual([hunk.oldLines, hunk.newLines]);
      }
    }
  });

  it("numbers lines on both sides", () => {
    const totals = findFile(diff, "src/orders/totals.ts") as DiffFile;
    expect(totals.hunks).toHaveLength(6);
    const lines = allLines(totals);

    const removed = lines.find((line) => line.kind === "del");
    expect(removed).toMatchObject({
      oldLine: 37,
      newLine: null,
      text: "  const shippingFeeCents = basket.lines.length === 0 ? 0 : STANDARD_SHIPPING_CENTS;",
    });
    expect(lines.find((line) => line.newLine === 55)).toMatchObject({
      kind: "add",
      oldLine: null,
      text: "  const freeShippingGapCents = freeShippingGap(basket, subtotalCents);",
    });
    expect(lines.find((line) => line.newLine === 57)).toMatchObject({
      kind: "context",
      oldLine: 38,
      text: "  const taxableCents = subtotalCents - discountCents + shippingFeeCents;",
    });
  });

  it("keeps the text after the hunk header", () => {
    const totals = findFile(diff, "src/orders/totals.ts") as DiffFile;
    expect(totals.hunks[1]).toMatchObject({
      oldStart: 5,
      oldLines: 6,
      newStart: 6,
      newLines: 8,
      section: "export interface Totals {",
    });
    expect(totals.hunks[0]?.section).toBe("");
  });

  it("reproduces every hunk line of the diff text", () => {
    const expected = fixtureText
      .split("\n")
      .filter((line) => /^[+\- ]/.test(line) && !/^(\+\+\+|---) /.test(line));
    expect(diff.files.flatMap(body)).toEqual(expected);
  });

  it("is plain JSON", () => {
    expect(JSON.parse(JSON.stringify(diff))).toEqual(diff);
  });
});

describe("parseDiff special cases", () => {
  it("returns no files for empty text", () => {
    expect(parseDiff("").files).toEqual([]);
    expect(parseDiff("not a diff\n").files).toEqual([]);
  });

  it("deleted file: identified by its old path, lines only on the old side", () => {
    const file = only(samples.DELETED_FILE);
    expect(file).toMatchObject({
      path: "src/legacy.ts",
      oldPath: null,
      status: "deleted",
      oldMode: "100644",
      newMode: null,
      additions: 0,
      deletions: 3,
    });
    expect(allLines(file).map((line) => [line.oldLine, line.newLine])).toEqual([
      [1, null],
      [2, null],
      [3, null],
    ]);
  });

  it("added file", () => {
    const file = only(samples.ADDED_FILE);
    expect(file).toMatchObject({
      path: "src/added.ts",
      status: "added",
      additions: 1,
      deletions: 0,
    });
    expect(allLines(file)).toEqual([
      { kind: "add", oldLine: null, newLine: 1, text: "export const NEW = true;" },
    ]);
  });

  it("empty added file: a file with no hunks", () => {
    const file = only(samples.EMPTY_ADDED_FILE);
    expect(file).toMatchObject({ path: "src/empty.ts", status: "added", binary: false, hunks: [] });
  });

  it("pure rename: new path, old path, no hunks", () => {
    const file = only(samples.PURE_RENAME);
    expect(file).toMatchObject({
      path: "src/renamed.ts",
      oldPath: "src/before.ts",
      status: "renamed",
      similarity: 100,
      hunks: [],
    });
  });

  it("rename with changes", () => {
    const file = only(samples.RENAME_WITH_CHANGES);
    expect(file).toMatchObject({
      path: "src/moved-to.ts",
      oldPath: "src/moved-from.ts",
      status: "renamed",
      similarity: 82,
      additions: 1,
      deletions: 1,
    });
    expect(file.hunks[0]?.section).toBe("export function round(n: number): number {");
    expect(allLines(file).find((line) => line.kind === "add")).toMatchObject({ newLine: 6 });
  });

  it("copied file", () => {
    const file = only(samples.COPIED_FILE);
    expect(file).toMatchObject({
      path: "src/copy.ts",
      oldPath: "src/template.ts",
      status: "copied",
    });
  });

  it("binary files: added, changed and deleted", () => {
    expect(only(samples.BINARY_ADDED)).toMatchObject({
      path: "assets/logo.png",
      status: "added",
      binary: true,
      hunks: [],
    });
    expect(only(samples.BINARY_CHANGED)).toMatchObject({
      path: "assets/icon.png",
      status: "modified",
      binary: true,
      hunks: [],
    });
    expect(only(samples.BINARY_DELETED)).toMatchObject({
      path: "assets/old.png",
      status: "deleted",
      binary: true,
      hunks: [],
    });
  });

  it("binary file as a git binary patch: the encoded data is not read as lines", () => {
    const file = only(samples.GIT_BINARY_PATCH);
    expect(file).toMatchObject({
      path: "assets/dot.png",
      status: "added",
      binary: true,
      hunks: [],
    });
  });

  it("mode change only: a file with both modes and no hunks", () => {
    const file = only(samples.MODE_CHANGE_ONLY);
    expect(file).toMatchObject({
      path: "scripts/deploy.sh",
      status: "modified",
      oldMode: "100644",
      newMode: "100755",
      hunks: [],
    });
  });

  it("mode change with content", () => {
    const file = only(samples.MODE_CHANGE_WITH_CONTENT);
    expect(file).toMatchObject({
      oldMode: "100644",
      newMode: "100755",
      additions: 1,
      deletions: 0,
    });
    expect(body(file)).toEqual([" #!/bin/sh", "+set -e", " echo build"]);
  });

  it("no newline at end of file, on both sides", () => {
    const file = only(samples.NO_NEWLINE_BOTH);
    expect(allLines(file)).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: "first" },
      { kind: "context", oldLine: 2, newLine: 2, text: "second" },
      { kind: "del", oldLine: 3, newLine: null, text: "third", noNewline: true },
      { kind: "add", oldLine: null, newLine: 3, text: "fourth", noNewline: true },
    ]);
  });

  it("no newline at end of file, marker after the last line of the hunk", () => {
    const file = only(samples.NO_NEWLINE_NEW_ONLY);
    expect(allLines(file)).toEqual([
      { kind: "context", oldLine: 1, newLine: 1, text: "alpha" },
      { kind: "del", oldLine: 2, newLine: null, text: "beta" },
      { kind: "add", oldLine: null, newLine: 2, text: "beta", noNewline: true },
    ]);
  });

  it("changed lines that look like file header lines stay lines", () => {
    const file = only(samples.LINES_LIKE_HEADERS);
    expect(file.path).toBe("docs/query.sql");
    expect(body(file)).toEqual([
      "--- old comment",
      " SELECT 1;",
      "-++ marker",
      "+++ marker two",
      "+-- new comment",
    ]);
    expect([file.additions, file.deletions]).toEqual([2, 2]);
  });

  it("path with a space", () => {
    expect(only(samples.PATH_WITH_SPACE).path).toBe("docs/with space.md");
    const headerOnly = samples.PATH_WITH_SPACE.split("\n").slice(0, 2).join("\n");
    expect(only(headerOnly).path).toBe("docs/with space.md");
  });

  it("quoted path with non-ASCII characters", () => {
    const file = only(samples.QUOTED_PATH);
    expect(file.path).toBe("docs/café.md");
    expect(allLines(file).at(-1)?.text).toBe("bonjour à tous");
    const headerOnly = samples.QUOTED_PATH.split("\n")[0] as string;
    expect(only(headerOnly).path).toBe("docs/café.md");
  });

  it("plain unified diff without git headers", () => {
    const { files } = parseDiff(samples.PLAIN_UNIFIED);
    expect(files.map((file) => file.path)).toEqual(["notes.txt", "other.txt"]);
    expect(files.map((file) => [file.additions, file.deletions])).toEqual([
      [1, 1],
      [1, 1],
    ]);
  });

  it("several files in one diff keep their order and their own hunks", () => {
    const text =
      samples.DELETED_FILE +
      samples.PURE_RENAME +
      samples.BINARY_ADDED +
      samples.MODE_CHANGE_ONLY +
      samples.REMOVAL_ENDS_HUNK +
      samples.EMPTY_ADDED_FILE;
    const { files } = parseDiff(text);
    expect(files.map((file) => [file.path, file.hunks.length])).toEqual([
      ["src/legacy.ts", 1],
      ["src/renamed.ts", 0],
      ["assets/logo.png", 0],
      ["scripts/deploy.sh", 0],
      ["src/keep.ts", 1],
      ["src/empty.ts", 0],
    ]);
  });

  it("reads Windows line endings in header lines and keeps them out of paths", () => {
    const file = only(samples.ADDED_FILE.replaceAll("\n", "\r\n"));
    expect(file.path).toBe("src/added.ts");
    expect(file.status).toBe("added");
    expect(allLines(file)).toHaveLength(1);
  });
});

describe("unquotePath", () => {
  it("leaves plain paths alone", () => {
    expect(unquotePath("src/a.ts")).toBe("src/a.ts");
  });

  it("decodes octal bytes and escapes", () => {
    expect(unquotePath('"caf\\303\\251.md"')).toBe("café.md");
    expect(unquotePath('"a\\tb\\"c\\\\d"')).toBe('a\tb"c\\d');
    expect(unquotePath('"\\360\\237\\232\\200.txt"')).toBe("🚀.txt");
  });
});
