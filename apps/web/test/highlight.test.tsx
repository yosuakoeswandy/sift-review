// @vitest-environment jsdom
import type { DiffLine } from "@sift/api-types";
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

  it("knows no language for a name that is a property of every object", () => {
    expect(languageOf("lib/constructor")).toBeNull();
    expect(languageOf("lib/__proto__")).toBeNull();
  });

  it("knows env files by their name", () => {
    expect(languageOf(".env")).toBe("dotenv");
    expect(languageOf("app/.env.local")).toBe("dotenv");
    expect(languageOf("production.env")).toBe("dotenv");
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

describe("the colours of the dark theme", () => {
  const coloursOf = async (code: string, language: string) =>
    Object.fromEntries(
      (await tokenize(code, language)).flat().map((token) => [token.text.trim(), token.dark]),
    );

  it("tell keywords, strings, values, functions, types and properties apart", async () => {
    const dark = await coloursOf(
      'class Tab extends Base {\n  open(id: number) { return this.find(id).name ?? "none"; } // why\n}',
      "ts",
    );
    expect(dark).toMatchObject({
      class: "#83d6c5",
      return: "#83d6c5",
      this: "#83d6c5",
      Tab: "#87c3ff",
      number: "#87c3ff",
      open: "#efb080",
      find: "#efb080",
      name: "#aa9bf5",
      '"none"': "#e394dc",
      "// why": "#7d7d7d",
    });
    const json = await coloursOf('{ "total": 12, "paid": true }', "json");
    expect(json).toMatchObject({ total: "#aa9bf5", "12": "#ebc88d", true: "#83d6c5" });
  });

  it("leave names, signs and brackets in the page's text colour", async () => {
    const tokens = (await tokenize("const total = sum(a, b) + 1;", "ts")).flat();
    const plain = tokens.filter((token) => token.dark === undefined).map((token) => token.text);
    expect(plain.join("")).toContain(" total = ");
    expect(plain.join("")).toContain("(a, b) + ");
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

describe("DiffLines in the Files view after a smaller piece", () => {
  // Fresh lines for each test, as the colours are kept per line object.
  const hunk = () => {
    const lines = parseDiff(DIFF).files[0]?.hunks[0]?.lines;
    if (!lines) throw new Error("The sample diff has no hunk.");
    return lines;
  };
  const colours = (row: Element | null | undefined) =>
    [...(row?.querySelectorAll("[data-token]") ?? [])].map((token) =>
      (token as HTMLElement).style.getPropertyValue("--code-light"),
    );

  async function hunkAfter(piece: (lines: readonly DiffLine[]) => DiffLine[]) {
    const lines = hunk();
    const first = render(<DiffLines lines={piece(lines)} path="src/tab.ts" label="Piece" />);
    await waitFor(() => expect(first.container.querySelector("[data-token]")).not.toBeNull(), {
      timeout: 5000,
    });
    first.unmount();
    const { container } = render(<DiffLines lines={lines} path="src/tab.ts" label="Hunk" />);
    await waitFor(() => expect(container.querySelector("[data-token]")).not.toBeNull(), {
      timeout: 5000,
    });
    const rows = [...container.querySelectorAll("[data-kind]")];
    const [comment] = colours(rows[0]);
    expect(comment).toMatch(/^#/);
    // "   and longer */" is inside the comment that the hunk's first line opens.
    const inside = rows.find((row) => row.textContent?.includes("and longer"));
    expect(colours(inside).length).toBeGreaterThan(0);
    expect(new Set(colours(inside))).toEqual(new Set([comment]));
  }

  it("colours a line with its whole hunk, not as a decision card showed it alone", async () => {
    await hunkAfter((lines) => lines.filter((line) => line.text.includes("and longer")));
  });

  it("colours the rest of a hunk as one piece when lines in its middle were coloured first", async () => {
    await hunkAfter((lines) => lines.slice(1, 3));
  });
});
