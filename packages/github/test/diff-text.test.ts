import { parseDiff } from "@sift/diff";
import { describe, expect, it } from "vitest";
import { diffFromFiles, type RestFile } from "../src/index.ts";

const file = (over: Partial<RestFile>): RestFile => ({
  filename: "a.txt",
  status: "modified",
  additions: 0,
  deletions: 0,
  changes: 0,
  ...over,
});

const PATCH = "@@ -1,2 +1,2 @@\n one\n-two\n+2\n\\ No newline at end of file";

describe("diffFromFiles", () => {
  it("writes text that the diff parser reads back", () => {
    const { text, omittedPaths } = diffFromFiles([
      file({ filename: "src/a.ts", additions: 1, deletions: 1, changes: 2, patch: PATCH }),
      file({
        filename: "new.ts",
        status: "added",
        additions: 1,
        changes: 1,
        patch: "@@ -0,0 +1 @@\n+x",
      }),
      file({
        filename: "old.ts",
        status: "removed",
        deletions: 1,
        changes: 1,
        patch: "@@ -1 +0,0 @@\n-x",
      }),
      file({ filename: "b.ts", previous_filename: "c.ts", status: "renamed" }),
      file({
        filename: "e.ts",
        previous_filename: "d.ts",
        status: "renamed",
        additions: 1,
        deletions: 1,
        changes: 2,
        patch: PATCH,
      }),
      file({ filename: "logo.png" }),
      file({ filename: "huge.json", additions: 9000, changes: 9000 }),
      file({ filename: "docs/café notes.md", changes: 2, patch: PATCH }),
      file({ filename: 'we"ird\tname.md', changes: 2, patch: PATCH }),
    ]);
    expect(omittedPaths).toEqual(["huge.json"]);
    const { files } = parseDiff(text);
    expect(
      files.map((f) => [f.path, f.oldPath, f.status, f.additions, f.deletions, f.binary]),
    ).toEqual([
      ["src/a.ts", null, "modified", 1, 1, false],
      ["new.ts", null, "added", 1, 0, false],
      ["old.ts", null, "deleted", 0, 1, false],
      ["b.ts", "c.ts", "renamed", 0, 0, false],
      ["e.ts", "d.ts", "renamed", 1, 1, false],
      ["logo.png", null, "modified", 0, 0, true],
      ["huge.json", null, "modified", 0, 0, false],
      ["docs/café notes.md", null, "modified", 1, 1, false],
      ['we"ird\tname.md', null, "modified", 1, 1, false],
    ]);
    expect(files[0]?.hunks[0]?.lines.at(-1)).toMatchObject({ text: "2", noNewline: true });
  });

  it("tells an empty file from one whose content is not sent", () => {
    const empty = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";
    const { text, omittedPaths } = diffFromFiles([
      file({ filename: "new.png", status: "added", sha: "1f00" }),
      file({ filename: "old.png", status: "removed", sha: "2f00" }),
      file({ filename: ".gitkeep", status: "added", sha: empty }),
      file({ filename: "gone.txt", status: "removed", sha: empty }),
    ]);
    expect(omittedPaths).toEqual(["new.png", "old.png"]);
    expect(parseDiff(text).files.map((f) => [f.path, f.status])).toEqual([
      ["new.png", "added"],
      ["old.png", "deleted"],
      [".gitkeep", "added"],
      ["gone.txt", "deleted"],
    ]);
  });

  it("is not confused by a line that looks like a header", () => {
    const { text } = diffFromFiles([
      file({ changes: 2, patch: "@@ -1 +1 @@\n--- a/x\n+++ b/x" }),
      file({ filename: "b.txt", changes: 1, patch: "@@ -0,0 +1 @@\n+y" }),
    ]);
    expect(parseDiff(text).files.map((f) => [f.path, f.additions, f.deletions])).toEqual([
      ["a.txt", 1, 1],
      ["b.txt", 1, 0],
    ]);
  });
});
