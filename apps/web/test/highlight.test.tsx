// @vitest-environment jsdom
import { parseDiff } from "@sift/diff";
import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DiffLines } from "@/components/pull-request/diff-lines";
import { runsOf } from "@/lib/highlight";
import { languageOf, tokenize } from "@/lib/highlighter";

const DIFF = `diff --git a/src/tab.ts b/src/tab.ts
--- a/src/tab.ts
+++ b/src/tab.ts
@@ -1,4 +1,5 @@
 /* A tab
-   that is old */
+   that is new
+   and longer */
 const total = "sum";
@@ -20,1 +21,1 @@ function later() {
-  return 1;
+  return 2;
`;

const [file] = parseDiff(DIFF).files;
if (!file) throw new Error("The sample diff has no file.");
const lines = file.hunks.flatMap((hunk) => hunk.lines);

describe("runsOf", () => {
  it("starts a new run where the line numbers jump", () => {
    const runs = runsOf(lines);
    expect(runs.map((run) => run.length)).toEqual([5, 2]);
  });

  it("keeps a hunk together", () => {
    expect(runsOf(file.hunks[0]?.lines ?? [])).toHaveLength(1);
  });
});

describe("languageOf", () => {
  it("knows a language by its extension, by another extension and by the file's name", () => {
    expect(languageOf("src/tab.ts")).toBe("ts");
    expect(languageOf("include/tab.h")).toBe("c");
    expect(languageOf("docker/Dockerfile")).toBe("dockerfile");
  });

  it("knows no language for an unknown or missing extension", () => {
    expect(languageOf("notes.unknownext")).toBeNull();
    expect(languageOf("LICENSE")).toBeNull();
    expect(languageOf(".gitignore")).toBeNull();
  });
});

describe("tokenize", () => {
  it("carries a comment over lines and gives each line its own tokens", async () => {
    const tokens = await tokenize('/* a\n   b */\nconst x = "y";', "ts");
    expect(tokens).toHaveLength(3);
    expect(tokens.map((line) => line.map((token) => token.text).join(""))).toEqual([
      "/* a",
      "   b */",
      'const x = "y";',
    ]);
    // The second line is still the comment, so it has the comment's colour.
    const comment = tokens[0]?.[0]?.light;
    expect(comment).toBeDefined();
    expect(tokens[1]?.[0]?.light).toBe(comment);
    // The string differs from the keyword.
    const keyword = tokens[2]?.find((token) => token.text === "const");
    const string = tokens[2]?.find((token) => token.text.includes("y"));
    expect(keyword?.light).toBeDefined();
    expect(keyword?.light).not.toBe(string?.light);
  });
});

describe("DiffLines", () => {
  it("colours the lines of a known language without changing their text", async () => {
    const { container } = render(<DiffLines lines={lines} path={file.path} label="Diff" />);
    const text = () =>
      [...container.querySelectorAll("[data-kind] > span:last-child")].map(
        (span) => span.textContent,
      );
    const before = text();
    await waitFor(() => expect(container.querySelector("[data-token]")).not.toBeNull(), {
      timeout: 5000,
    });
    expect(text()).toEqual(before);
    // The removed line, inside the comment that the old side opens, is coloured as a comment.
    const removed = container.querySelector('[data-kind="del"] [data-token]') as HTMLElement;
    expect(removed.textContent).toBe("   that is old */");
    expect(removed.style.getPropertyValue("--code-light")).toMatch(/^#/);
    expect(screen.getByRole("region", { name: "Diff" })).toBeDefined();
  });

  it("leaves the lines plain without a path", async () => {
    const { container } = render(<DiffLines lines={lines} label="Diff" />);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(container.querySelector("[data-token]")).toBeNull();
  });
});
