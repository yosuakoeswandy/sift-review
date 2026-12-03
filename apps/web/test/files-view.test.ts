import type { DiffFile, PrDiff, Triage } from "@sift/api-types";
import { parseDiff } from "@sift/diff";
import { describe, expect, it } from "vitest";
import {
  cardOrder,
  FILE_OPEN_LIMIT,
  fileStartsOpen,
  fileTree,
  fileViews,
  noLinesReason,
  splitRows,
  threadsElsewhere,
  type FileView,
  type TreeNode,
} from "../src/lib/files-view";
import { filesSearch, filesView, keptSearch, parsePullRequestSearch } from "../src/lib/pr-search";
import { decisionViews, shownDiff, threadPlace } from "../src/lib/pr-view";
import {
  commentOf,
  HEAD,
  prOf,
  sampleFiles,
  sampleTriage,
  stalePr,
  threadOf,
  triageOf,
  untriagedPr,
} from "./pr-fixture";

/** "src/ [a.ts b/ [c.ts]]" */
const show = (nodes: TreeNode[]): string =>
  nodes
    .map((node) => (node.kind === "file" ? node.name : `${node.name}/ [${show(node.children)}]`))
    .join(" ");

describe("the folder tree", () => {
  it("merges chains of folders that hold nothing else", () => {
    expect(show(fileTree(["a/b/c/one.ts", "a/b/c/two.ts"]))).toBe("a/b/c/ [one.ts two.ts]");
    expect(show(fileTree(["a/b/one.ts", "a/c/d/two.ts"]))).toBe("a/ [b/ [one.ts] c/d/ [two.ts]]");
    // A file in between stops the chain.
    expect(show(fileTree(["a/x.ts", "a/b/c/y.ts"]))).toBe("a/ [b/c/ [y.ts] x.ts]");
  });

  it("is in path order with folders first, whatever order the paths come in", () => {
    expect(show(fileTree(["z.ts", "b/2.ts", "a/1.ts", "README.md", "b/1.ts"]))).toBe(
      "a/ [1.ts] b/ [1.ts 2.ts] README.md z.ts",
    );
  });

  it("gives every folder its whole path", () => {
    const [a] = fileTree(["a/b/one.ts", "a/c/d/two.ts"]);
    expect(a?.kind === "folder" && a.children.map((node) => node.path)).toEqual(["a/b", "a/c/d"]);
  });

  it("is narrowed by the filter, which looks at whole paths in any case", () => {
    const paths = ["src/Orders/totals.ts", "src/orders/refunds.ts", "docs/pricing.md"];
    expect(show(fileTree(paths, " ORDERS/t "))).toBe("src/Orders/ [totals.ts]");
    expect(fileTree(paths, "nothing")).toEqual([]);
  });

  it("holds names that objects have of their own", () => {
    expect(show(fileTree(["__proto__/constructor", "toString/x"]))).toBe(
      "__proto__/ [constructor] toString/ [x]",
    );
  });

  it("has every file of the sample", () => {
    expect(show(fileTree(sampleFiles().map((file) => file.path)))).toBe(
      "docs/ [pricing.md] locales/ [de.json en.json fr.json] src/ [" +
        "checkout/ [CheckoutPage.tsx FreeShippingBanner.tsx ShippingRow.tsx] config/ [flags.ts] " +
        "invoices/ [renderInvoice.ts] orders/ [totals.test.ts totals.ts]]",
    );
  });
});

/** Where something sits: the line's numbers, "-37" for a removed one. */
const at = (line: { oldLine: number | null; newLine: number | null }) =>
  line.newLine === null ? `-${line.oldLine}` : `${line.newLine}`;

function sampleViews(triage: Triage = sampleTriage()): FileView[] {
  const pr = prOf({ triage: triageOf(triage) });
  const { diff } = shownDiff(pr);
  if (!diff) throw new Error("no diff");
  return fileViews(diff, triage, decisionViews(pr, "dnovak"), []);
}

const DIFF = `diff --git a/a.ts b/a.ts
index 1..2 100644
--- a/a.ts
+++ b/a.ts
@@ -1,6 +1,5 @@
 one
-two
-three
+TWO
 four
 five
-six
`;

function view(
  files: Partial<Triage["files"][number]>,
  decisions: Partial<Triage["decisions"][number]>[] = [],
  threads = [] as ReturnType<typeof threadOf>[],
): FileView {
  const base = sampleTriage();
  const [decision] = base.decisions;
  if (!decision) throw new Error("no decision");
  const triage: Triage = {
    ...base,
    files: [{ path: "a.ts", attention: "must-read", category: "logic", reason: "Why", ...files }],
    decisions: decisions.map((over, index) => ({ ...decision, id: `d${index + 1}`, ...over })),
  };
  const diff: PrDiff = { headSha: HEAD, files: parseDiff(DIFF).files, partial: null };
  const pr = prOf({ triage: triageOf(triage, { diff }) });
  const [first] = fileViews(diff, triage, decisionViews(pr, "dnovak"), threads);
  if (!first) throw new Error("no file");
  return first;
}

const anchor = (side: "LEFT" | "RIGHT", startLine: number, endLine = startLine) => ({
  path: "a.ts",
  side,
  startLine,
  endLine,
});
const marks = ({ notes }: FileView) =>
  [...notes.marks].flatMap(([line, list]) => list.map((mark) => `${mark.number}@${at(line)}`));
const cards = ({ notes }: FileView) =>
  [...notes.cards].flatMap(([line, list]) => list.map((card) => `${card.number}@${at(line)}`));
const focused = ({ notes }: FileView) => [...notes.focus.keys()].map(at);

describe("decision markers", () => {
  it("of the sample sit on the lines its anchors name, and nowhere else", () => {
    const placed = sampleViews().flatMap((one) =>
      [...one.notes.marks].flatMap(([line, list]) =>
        list.map((mark) => `${mark.number} ${one.file.path} ${at(line)} ${line.text.trim()}`),
      ),
    );
    expect(placed).toEqual([
      expect.stringMatching(/^5 locales\/fr.json 7 "checkout.freeShipping.gap"/),
      expect.stringMatching(/^6 src\/checkout\/ShippingRow.tsx 17 \{isFree/),
      "4 src/config/flags.ts 14 free_shipping: false,",
      expect.stringMatching(/^2 src\/invoices\/renderInvoice.ts 7 const totals/),
      expect.stringMatching(/^6 src\/invoices\/renderInvoice.ts 9 const shipping/),
      expect.stringMatching(/^1 src\/orders\/totals.ts 55 const freeShippingGapCents/),
      expect.stringMatching(/^3 src\/orders\/totals.ts 57 const taxableCents/),
      expect.stringMatching(/^5 src\/orders\/totals.ts 19 export const FREE_SHIPPING/),
    ]);
  });

  it("cover every line of a range, but not the removed lines that travel with it", () => {
    expect(marks(view({}, [{ anchors: [anchor("RIGHT", 1, 3)] }]))).toEqual(["1@1", "1@2", "1@3"]);
  });

  it("sit on removed and unchanged lines of the old file", () => {
    expect(marks(view({}, [{ anchors: [anchor("LEFT", 1, 3)] }]))).toEqual(["1@1", "1@-2", "1@-3"]);
  });

  it("of two decisions share a line, and one decision marks a line once", () => {
    const one = view({}, [
      { anchors: [anchor("RIGHT", 3), anchor("LEFT", 4)] },
      { anchors: [anchor("RIGHT", 3)] },
    ]);
    expect(marks(one)).toEqual(["1@3", "2@3"]);
  });
});

describe("decision cards", () => {
  it("of the sample: eight, in the order of the diff", () => {
    expect(cardOrder(sampleViews()).map((card) => `${card.decisionId} ${card.path}`)).toEqual([
      "d5 locales/fr.json",
      "d6 src/checkout/ShippingRow.tsx",
      "d4 src/config/flags.ts",
      "d2 src/invoices/renderInvoice.ts",
      "d6 src/invoices/renderInvoice.ts",
      "d5 src/orders/totals.ts",
      "d1 src/orders/totals.ts",
      "d3 src/orders/totals.ts",
    ]);
  });

  it("go under the last line of all anchors in the file, whatever their order", () => {
    expect(cards(view({}, [{ anchors: [anchor("RIGHT", 3), anchor("RIGHT", 1)] }]))).toEqual([
      "1@3",
    ]);
    expect(cards(view({}, [{ anchors: [anchor("RIGHT", 2), anchor("LEFT", 2)] }]))).toEqual([
      "1@2",
    ]);
  });

  it("go under the removed lines that end a hunk and travel with the anchor", () => {
    const one = view({}, [{ anchors: [anchor("RIGHT", 4)] }]);
    expect([cards(one), marks(one)]).toEqual([["1@-6"], ["1@4"]]);
  });
});

describe("focus ranges", () => {
  it("cover their lines and the removed ones that travel with them", () => {
    const one = view({ focus: [{ side: "RIGHT", startLine: 2, endLine: 3, note: "Look" }] });
    expect(focused(one)).toEqual(["-2", "-3", "2", "3"]);
    expect([...one.notes.focusStart].map(([line, [band]]) => [at(line), band])).toEqual([
      ["-2", { side: "RIGHT", note: "Look", linesText: "lines 2–3" }],
    ]);
  });

  it("of the sample have the notes of the triage", () => {
    const notes = sampleViews().flatMap((one) =>
      [...one.notes.focusStart.values()].flat().map((band) => `${one.name} ${band.linesText}`),
    );
    expect(notes).toEqual([
      "flags.ts line 14",
      "renderInvoice.ts lines 7–9",
      "totals.ts lines 36–46",
      "totals.ts lines 55–57",
    ]);
  });
});

describe("review threads", () => {
  const thread = (over: Parameters<typeof threadOf>[1]) =>
    threadOf([commentOf("lena-b", `2026-11-24T10:00:00Z`)], { path: "a.ts", ...over });

  it("go under the last of their lines, on their side", () => {
    const one = view(
      {},
      [],
      [
        thread({ id: "right", line: 2 }),
        thread({ id: "left", side: "LEFT", startLine: 2, line: 3 }),
        thread({ id: "context", side: "LEFT", line: 4 }),
      ],
    );
    expect([...one.notes.threads].map(([line, list]) => [at(line), list.map((t) => t.id)])).toEqual(
      [
        ["2", ["right"]],
        ["-3", ["left"]],
        ["3", ["context"]],
      ],
    );
    expect(one.looseThreads).toEqual([]);
  });

  it("name their lines, also when GitHub has the first one on the other side", () => {
    expect(threadPlace(thread({ startLine: 2, line: 4 }))).toBe("lines 2–4");
    expect(threadPlace(thread({ startLine: 9, line: 7 }))).toBe("line 7");
    expect(threadPlace(thread({ line: null }))).toBeNull();
  });

  it("without a line in the diff are under the file's header", () => {
    const one = view(
      {},
      [],
      [
        thread({ id: "far", line: 99 }),
        thread({ id: "gone", line: null, isOutdated: true }),
        thread({ id: "old", line: 2, isOutdated: true }),
      ],
    );
    expect(one.looseThreads.map((t) => t.id)).toEqual(["far", "gone", "old"]);
    expect(one.notes.threads.size).toBe(0);
  });

  it("of files that are not in the diff are not lost", () => {
    const diff: PrDiff = { headSha: HEAD, files: sampleFiles(), partial: null };
    const there = threadOf([commentOf("a", "2026-11-24T10:00:00Z")]);
    const gone = threadOf([commentOf("a", "2026-11-24T11:00:00Z")], { path: "gone.ts" });
    expect(threadsElsewhere(diff, [there, gone])).toEqual([gone]);
  });
});

it("a diff that was not triaged has no notes", () => {
  const { diff, triage } = shownDiff(untriagedPr());
  if (!diff) throw new Error("no diff");
  for (const one of fileViews(diff, triage, [], [])) {
    expect([one.attention, one.reason]).toEqual([null, null]);
    const { notes } = one;
    expect([notes.marks, notes.cards, notes.focus, notes.threads].map((m) => m.size)).toEqual([
      0, 0, 0, 0,
    ]);
  }
});

describe("the split layout", () => {
  const rows = (text: string) =>
    splitRows(parseDiff(text).files[0]?.hunks[0]?.lines ?? []).map(
      ({ left, right }) => `${left?.text ?? "·"} | ${right?.text ?? "·"}`,
    );

  it("pairs the first removed line with the first added one, and so on", () => {
    expect(rows(DIFF)).toEqual([
      "one | one",
      "two | TWO",
      "three | ·",
      "four | four",
      "five | five",
      "six | ·",
    ]);
  });

  it("leaves the old side empty for added lines", () => {
    expect(rows("--- a/a\n+++ b/a\n@@ -1 +1,3 @@\n x\n+y\n+z\n")).toEqual([
      "x | x",
      "· | y",
      "· | z",
    ]);
  });

  it("shows every line of the sample once", () => {
    for (const { lines } of sampleFiles().flatMap((file) => file.hunks)) {
      const shown = new Set(splitRows(lines).flatMap(({ left, right }) => [left, right]));
      shown.delete(null);
      expect(shown).toEqual(new Set(lines));
    }
  });
});

describe("a file without lines", () => {
  const file = (over: Partial<DiffFile>): DiffFile => ({
    path: "a",
    oldPath: null,
    status: "modified",
    binary: false,
    oldMode: null,
    newMode: null,
    similarity: null,
    additions: 0,
    deletions: 0,
    hunks: [],
    ...over,
  });
  it.each([
    [file({ binary: true }), false, /^Binary/],
    [file({ status: "renamed", similarity: 100 }), false, /^Renamed/],
    [file({ status: "copied" }), false, /^Copied/],
    [file({ oldMode: "100644", newMode: "100755" }), false, /from 100644 to 100755/],
    [
      file({ status: "renamed", oldMode: "100644", newMode: "100755" }),
      false,
      /^Renamed.* from 100644 to 100755/,
    ],
    [file({ status: "added", newMode: "100644" }), false, /^Empty/],
    [file({ status: "deleted", oldMode: "100644" }), false, /^Empty/],
    [file({}), true, /GitHub does not send/],
    // Withheld lines are the more useful thing to know.
    [file({ status: "renamed" }), true, /GitHub does not send/],
  ])("%#", (one, omitted, reason) => {
    expect(noLinesReason(one, omitted)).toMatch(reason);
  });

  it("is told from one with lines, and from one whose lines GitHub withheld", () => {
    const partial = { omittedPaths: ["a"], missingFiles: 0 };
    const views = fileViews(
      { headSha: HEAD, files: [file({}), ...sampleFiles().slice(0, 1)], partial },
      null,
      [],
      [],
    );
    expect(views.map((one) => one.noLines !== null)).toEqual([true, false]);
    expect(views[0]?.noLines).toMatch(/GitHub does not send/);
  });
});

it("files start closed when deleted or above a number of changed lines", () => {
  const [first] = sampleFiles();
  if (!first) throw new Error("no file");
  const sized = (additions: number, deletions = 0): DiffFile => ({
    ...first,
    status: "modified",
    additions,
    deletions,
  });
  expect(fileStartsOpen(sized(FILE_OPEN_LIMIT))).toBe(true);
  expect(fileStartsOpen(sized(FILE_OPEN_LIMIT, 1))).toBe(false);
  expect(fileStartsOpen({ ...sized(1), status: "deleted" })).toBe(false);
});

describe("the address", () => {
  it.each([
    [{}, {}],
    [{ tab: "nope", view: "nope", layout: "unified" }, {}],
    [
      { tab: "files", view: "files", layout: "split", diff: "triaged", x: 1 },
      { tab: "files", view: "files", layout: "split", diff: "triaged" },
    ],
    // Kept for the way back; another tab shows no diff.
    [
      { tab: "commits", view: "walkthrough", layout: "split", diff: "triaged" },
      { tab: "commits", view: "walkthrough", layout: "split" },
    ],
    [{ tab: "files", diff: "current" }, { tab: "files" }],
  ])("%j", (search, parsed) => {
    expect(parsePullRequestSearch(search)).toEqual(parsed);
  });

  it("of another tab keeps the view and the layout", () => {
    expect(
      keptSearch({ tab: "files", view: "walkthrough", layout: "split", diff: "triaged" }),
    ).toEqual({ view: "walkthrough", layout: "split" });
  });

  it("of a place is in file order, in the layout of before", () => {
    expect(filesSearch({ view: "walkthrough", layout: "split" }, { diff: "triaged" })).toEqual({
      tab: "files",
      layout: "split",
      diff: "triaged",
    });
    expect(filesSearch({ tab: "files", diff: "triaged" })).toEqual({ tab: "files" });
  });

  it("of a decision's place is in the view of before", () => {
    const keepView = true;
    expect(filesSearch({ view: "walkthrough", layout: "split" }, { keepView })).toEqual({
      tab: "files",
      view: "walkthrough",
      layout: "split",
    });
    expect(filesSearch({ view: "files" }, { keepView })).toEqual({ tab: "files", view: "files" });
    expect(filesSearch({}, { keepView, diff: "triaged" })).toEqual({
      tab: "files",
      diff: "triaged",
    });
  });

  it("shows the walkthrough when it asks for one and there is one", () => {
    const walkthrough = { view: "walkthrough" } as const;
    expect(filesView(walkthrough, shownDiff(prOf()))).toBe("walkthrough");
    expect(filesView(walkthrough, shownDiff(stalePr()))).toBe("files");
    expect(filesView(walkthrough, shownDiff(stalePr(), "triaged"))).toBe("walkthrough");
    expect(filesView(walkthrough, shownDiff(untriagedPr()))).toBe("files");
  });

  it("shows the files otherwise", () => {
    for (const search of [{}, { view: "files" }] as const) {
      expect(filesView(search, shownDiff(prOf()))).toBe("files");
      expect(filesView(search, shownDiff(stalePr(), "triaged"))).toBe("files");
    }
  });
});
