import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrDiff, ReviewThread, Triage } from "@sift/api-types";
import { parseDiff } from "@sift/diff";
import { describe, expect, it } from "vitest";
import { fileViews, OPEN_LIMIT } from "../src/lib/files-view";
import { decisionViews, parseStepHash, stepHash } from "../src/lib/pr-view";
import {
  allSlices,
  placeOf,
  walkthroughView,
  type SliceView,
  type WalkthroughView,
} from "../src/lib/walkthrough-view";
import { commentOf, HEAD, prOf, sampleFiles, sampleTriage, threadOf, triageOf } from "./pr-fixture";

const agentTriage = () =>
  JSON.parse(
    readFileSync(
      join(import.meta.dirname, "../../../fixtures/acme-shop-88/sift-triage.agent.json"),
      "utf8",
    ),
  ) as Triage;

function viewOf(
  triage: Triage,
  diff: PrDiff = { headSha: HEAD, files: sampleFiles(), partial: null },
  threads: ReviewThread[] = [],
): WalkthroughView {
  const decisions = decisionViews(prOf({ triage: triageOf(triage, { diff }) }).triage);
  const view = walkthroughView(triage, fileViews(diff, triage, decisions, threads), decisions);
  if (!view) throw new Error("no walkthrough");
  return view;
}

const steps = (view: WalkthroughView) => view.flows.flatMap((flow) => flow.steps);
const slicesOf = (view: WalkthroughView, id: string) =>
  allSlices(view).filter((slice) => slice.stepId === id);
/** "+9 context" lines as "-37" removed, "+37" added, "37" unchanged (new number). */
const shown = (slice: SliceView | undefined) =>
  slice?.lines.map((line) =>
    line.kind === "del" ? `-${line.oldLine}` : `${line.kind === "add" ? "+" : ""}${line.newLine}`,
  );
/** Where each card is: "d1 s5-0 +55", its slice and the line above it. */
const cardPlaces = (view: WalkthroughView) =>
  allSlices(view).flatMap((slice) =>
    [...slice.cards].flatMap(([line, list]) =>
      list.map((card) => `${card.view.decision.id} ${slice.key} ${line.newLine ?? -1}`),
    ),
  );

describe("the hand-written sample", () => {
  const view = viewOf(sampleTriage());

  it("has its flows, its numbered steps and its unnumbered groups", () => {
    expect(view.flows.map((flow) => flow.steps.map((step) => step.number))).toEqual([
      [1, 2, 3, 4, 5, 6],
      [7],
    ]);
    expect(view.supporting.map((group) => group.number)).toEqual([null, null, null]);
  });

  it("places every changed line", () => {
    expect(view.coverage).toEqual({ changed: 114, placed: 114, repeats: 1, unplaced: [] });
    expect(view.unplacedDecisions).toEqual([]);
  });

  it("takes removed lines along with the new line after them", () => {
    expect(shown(slicesOf(view, "s5")[0])).toEqual([
      "52", "53", "54", "-37", "+55", "+56", "57", "58",
    ]); // prettier-ignore
  });

  it("names the step that a repeat is from, and does not count it", () => {
    const [, , repeat] = slicesOf(view, "s6");
    expect(repeat).toMatchObject({ repeat: true, additions: 0, deletions: 0, part: null });
    expect(repeat?.shownIn).toMatchObject({ id: "s4", number: 4 });
    expect(shown(repeat)).toEqual(["+37"]);
    expect(allSlices(view).filter((slice) => slice.shownIn !== null)).toHaveLength(1);
  });

  it("has one card for every anchor, in reading order", () => {
    expect(cardPlaces(view)).toEqual([
      "d5 s2-2 7",
      "d6 s3-0 17",
      "d5 s4-1 19",
      "d1 s5-0 55",
      "d3 s5-0 57",
      "d4 s6-0 14",
      "d2 s7-0 7",
      "d6 s7-0 9",
    ]);
    expect(view.cards.map((card) => card.decisionId)).toEqual(
      cardPlaces(view).map((place) => place.slice(0, 2)),
    );
    expect(steps(view).map((step) => step.decisions)).toEqual([0, 1, 1, 1, 2, 1, 2]);
    const [card] = [...(slicesOf(view, "s2")[2]?.cards.values() ?? [])].flat();
    expect(card?.elsewhere.map((anchor) => anchor.path)).toEqual(["src/orders/totals.ts"]);
  });

  it("names the step of every connector", () => {
    expect(steps(view).map((step) => step.from?.step?.number)).toEqual([
      undefined, 1, 1, 1, 4, 4, 5,
    ]); // prettier-ignore
    expect(steps(view)[4]?.from).toMatchObject({
      step: { title: "A basket qualifies at a subtotal of $50.00 or more, and only while the flag is on" },
      text: "computeTotals calls",
      symbol: "freeShippingGap",
    }); // prettier-ignore
  });

  it("counts lines per slice, step and flow", () => {
    const all = [...view.flows, ...view.supporting];
    const total = (key: "additions" | "deletions") => all.reduce((n, one) => n + one[key], 0);
    expect([total("additions"), total("deletions")]).toEqual([107, 7]);
    for (const step of [...steps(view), ...view.supporting]) {
      expect(step.additions).toBe(step.slices.reduce((n, slice) => n + slice.additions, 0));
    }
    expect(slicesOf(view, "s5")[0]).toMatchObject({ additions: 2, deletions: 1 });
  });

  it("derives tests and parts", () => {
    const tests = allSlices(view).filter((slice) => slice.isTest);
    expect(tests.map((slice) => slice.key)).toEqual(["s4-3", "g1-3"]);
    const totals = allSlices(view).filter((slice) => slice.path === "src/orders/totals.ts");
    expect(totals.map((slice) => slice.part?.number ?? "repeat")).toEqual([
      1, 2, 3, 4, 5, 6, "repeat", 7,
    ]); // prettier-ignore
    expect(slicesOf(view, "g2")[0]?.part).toBeNull();
  });

  it("starts with Skim/skip closed", () => {
    const walkthrough = sampleTriage().walkthrough;
    const skim = new Set([
      ...(walkthrough?.flows ?? []).flatMap((flow) =>
        flow.steps.flatMap((step) =>
          step.slices.flatMap((slice, i) =>
            slice.attention === "skim-or-skip" ? [`${step.id}-${i}`] : [],
          ),
        ),
      ),
      // Supporting changes are Skim/skip as a whole.
      ...(walkthrough?.supporting ?? []).flatMap((group) =>
        group.slices.map((_, i) => `${group.id}-${i}`),
      ),
    ]);
    expect(skim.size).toBeGreaterThan(0);
    for (const slice of allSlices(view)) {
      expect(slice.startsOpen).toBe(!skim.has(slice.key));
    }
  });

  it("shows a focus note at the first line of its range in each slice", () => {
    const notes = (id: string, index: number) =>
      [...(slicesOf(view, id)[index]?.notes.focusStart ?? [])].map(
        ([line, bands]) => `${line.newLine} ${bands[0]?.linesText}`,
      );
    expect(notes("s4", 0)).toEqual(["36 lines 36–46"]);
    expect(notes("s5", 1)).toEqual(["42 lines 36–46"]);
    expect(notes("s6", 2)).toEqual(["37 lines 36–46"]);
    expect(notes("s3", 0)).toEqual([]);
  });
});

describe("the agent-written sample", () => {
  const view = viewOf(agentTriage());

  it("is complete", () => {
    expect(view.flows.map((flow) => flow.steps.length)).toEqual([5, 2]);
    expect(view.coverage).toEqual({ changed: 114, placed: 114, repeats: 0, unplaced: [] });
    expect(view.unplacedDecisions).toEqual([]);
  });

  it("has a card for every anchor", () => {
    expect(cardPlaces(view)).toEqual([
      "d3 s2-1 7",
      "d2 s3-1 55",
      "d5 s4-0 19",
      "d1 s4-1 37",
      "d3 s4-1 39",
      "d4 s5-0 14",
      "d6 s6-0 11",
      "d1 s7-0 7",
    ]);
  });

  it("names steps of another flow", () => {
    expect(steps(view).map((step) => step.from?.step?.number)).toEqual([
      undefined, 1, 1, 3, 4, 3, 3,
    ]); // prettier-ignore
  });
});

// ---------------------------------------------------------------------------

const DIFF = `diff --git a/a.ts b/a.ts
index 1..2 100644
--- a/a.ts
+++ b/a.ts
@@ -1,6 +1,6 @@
 one
-two
+TWO
 three
+more
 four
-five
 six
diff --git a/gone.ts b/gone.ts
deleted file mode 100644
index 1..0
--- a/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-first
-second
diff --git a/pic.png b/pic.png
new file mode 100644
index 0000000..1111111
Binary files /dev/null and b/pic.png differ
`;

type Walk = NonNullable<Triage["walkthrough"]>;
type Step = Walk["flows"][number]["steps"][number];
const step = (id: string, slices: Step["slices"], over: Partial<Step> = {}): Step => ({
  id,
  title: `Title of ${id}`,
  note: "Note",
  slices,
  ...over,
});
const a = (startLine: number, endLine: number, over: Partial<Step["slices"][number]> = {}) => ({
  path: "a.ts",
  side: "RIGHT" as const,
  startLine,
  endLine,
  attention: "must-read" as const,
  ...over,
});
const GONE = {
  path: "gone.ts",
  side: "LEFT" as const,
  startLine: 1,
  endLine: 2,
  attention: "worth-a-look" as const,
};
const PIC = { path: "pic.png" };

/** Each list of steps is a flow. */
function made(
  flows: Step[][],
  {
    supporting = [GONE, PIC],
    anchors = [],
    threads = [],
    text = DIFF,
    focus,
  }: {
    supporting?: Partial<Step["slices"][number]>[];
    /** Each list is a decision. */
    anchors?: [number, number][][];
    threads?: ReviewThread[];
    text?: string;
    focus?: Triage["files"][number]["focus"];
  } = {},
): WalkthroughView {
  const base = sampleTriage();
  const [decision] = base.decisions;
  if (!decision) throw new Error("no decision");
  const triage: Triage = {
    ...base,
    files: [
      { path: "a.ts", attention: "must-read", category: "logic", reason: "Why", ...(focus && { focus }) },
      { path: "gone.ts", attention: "worth-a-look", category: "test", reason: "Why" },
      { path: "pic.png", attention: "skim-or-skip", category: "resource", reason: "Why" },
    ], // prettier-ignore
    decisions: anchors.map((list, index) => ({
      ...decision,
      id: `d${index + 1}`,
      anchors: list.map(([startLine, endLine]) => ({
        path: "a.ts",
        side: "RIGHT" as const,
        startLine,
        endLine,
      })),
    })),
    walkthrough: {
      ordering: "other",
      orderingNote: "Order",
      flows: flows.map((list, index) => ({
        id: `f${index + 1}`,
        title: "Flow",
        summary: "Summary",
        steps: list,
      })),
      supporting: [
        { id: "g1", title: "Rest", note: "Note", slices: supporting as { path: string }[] },
      ],
    },
  };
  return viewOf(triage, { headSha: HEAD, files: parseDiff(text).files, partial: null }, threads);
}

describe("slices", () => {
  it("of the old side show old lines", () => {
    const [slice] = slicesOf(made([[step("s1", [a(1, 6)])]]), "g1");
    expect(shown(slice)).toEqual(["-1", "-2"]);
    expect(slice).toMatchObject({ linesText: "old lines 1–2", additions: 0, deletions: 2 });
    expect(slice?.isTest).toBe(true);
  });

  it("of a path alone have no lines, and say why", () => {
    const [, slice] = slicesOf(made([[step("s1", [a(1, 6)])]]), "g1");
    expect(slice).toMatchObject({
      lines: [],
      linesText: null,
      noLines: "Binary file. There are no lines to show.",
    });
  });

  it("split over several steps travel with the new line after them", () => {
    const view = made([[step("s1", [a(1, 2)]), step("s2", [a(3, 6)])]]);
    expect(shown(slicesOf(view, "s1")[0])).toEqual(["1", "-2", "+2"]);
    expect(shown(slicesOf(view, "s2")[0])).toEqual(["3", "+4", "5", "-5", "6"]);
  });

  it("that the diff does not have say so", () => {
    const view = made([[step("s1", [a(1, 6), a(40, 50), { ...a(1, 1), path: "b.ts" }])]]);
    expect(slicesOf(view, "s1").map((slice) => slice.noLines)).toEqual([
      null,
      "These lines are not in the diff.",
      "These lines are not in the diff.",
    ]);
  });

  it("start closed when there is too much to open it all", () => {
    const lines = Array.from({ length: OPEN_LIMIT + 1 }, (_, i) => `+line ${i}`).join("\n");
    const text = `diff --git a/a.ts b/a.ts\nnew file mode 100644\n--- /dev/null\n+++ b/a.ts\n@@ -0,0 +1,${OPEN_LIMIT + 1} @@\n${lines}\n`;
    const open = (end: number) =>
      made([[step("s1", [a(1, end)])]], { text, supporting: [] }).flows[0]?.steps[0]?.slices[0]
        ?.startsOpen;
    expect([open(OPEN_LIMIT), open(OPEN_LIMIT + 1)]).toEqual([true, false]);
  });
});

describe("repeats", () => {
  it("name the step that has the lines in full, also a later one or a group", () => {
    const view = made(
      [[step("s1", [a(2, 2, { repeat: true }), a(6, 6, { repeat: true })]), step("s2", [a(1, 4)])]],
      { supporting: [GONE, PIC, { ...a(5, 6), attention: undefined }] },
    );
    expect(slicesOf(view, "s1").map((slice) => slice.shownIn)).toEqual([
      { id: "s2", number: 2, title: "Title of s2" },
      { id: "g1", number: null, title: "Rest" },
    ]);
    expect(view.coverage).toMatchObject({ changed: 6, placed: 6, repeats: 2, unplaced: [] });
    // Nothing in the step is its own, so it adds no lines.
    expect(steps(view)[0]).toMatchObject({ additions: 0, deletions: 0 });
  });

  it("do not count as placed", () => {
    const view = made([[step("s1", [a(1, 3), a(4, 6, { repeat: true })])]]);
    expect(view.coverage).toEqual({
      changed: 6,
      placed: 4,
      repeats: 1,
      unplaced: [{ path: "a.ts", lines: 2 }],
    });
    expect(slicesOf(view, "s1")[1]?.shownIn).toBeNull();
  });
});

describe("coverage", () => {
  it("counts a line once, and names files without lines that have no slice", () => {
    const view = made([[step("s1", [a(1, 6), a(2, 2)])]], { supporting: [GONE] });
    expect(view.coverage).toEqual({
      changed: 6,
      placed: 6,
      repeats: 0,
      unplaced: [{ path: "pic.png", lines: 0 }],
    });
  });
});

describe("cards", () => {
  it("go to the narrowest slice that holds the anchor, also a repeat", () => {
    const view = made([[step("s1", [a(1, 6)]), step("s2", [a(3, 5, { repeat: true })])]], {
      anchors: [[[4, 4]], [[2, 2]], [[5, 6]]],
    });
    expect(cardPlaces(view)).toEqual(["d2 s1-0 2", "d3 s1-0 6", "d1 s2-0 4"]);
  });

  it("stay out of a repeat that is no narrower, and out of supporting groups", () => {
    const view = made(
      [[step("s1", [a(4, 4, { repeat: true })]), step("s2", [a(4, 4)]), step("s3", [a(1, 3)])]],
      { anchors: [[[4, 4]], [[6, 6]]], supporting: [{ ...a(5, 6), attention: undefined }] },
    );
    expect(cardPlaces(view)).toEqual(["d1 s2-0 4"]);
    expect(view.unplacedDecisions.map((one) => one.decision.id)).toEqual(["d2"]);
  });

  it("of two anchors in one slice are one card, under the later anchor", () => {
    const one = made([[step("s1", [a(1, 6)])]], { anchors: [[[4, 4], [2, 2]]] }); // prettier-ignore
    expect(cardPlaces(one)).toEqual(["d1 s1-0 4"]);
    expect([...(slicesOf(one, "s1")[0]?.cards.values() ?? [])].flat()[0]?.elsewhere).toEqual([]);
    expect(one.anchors).toHaveLength(2);
    expect(one.flows[0]?.steps[0]?.decisions).toBe(1);

    const two = made([[step("s1", [a(1, 2), a(3, 6)])]], { anchors: [[[4, 4], [2, 2]]] }); // prettier-ignore
    expect(cardPlaces(two)).toEqual(["d1 s1-0 2", "d1 s1-1 4"]);
    expect([...(slicesOf(two, "s1")[0]?.cards.values() ?? [])].flat()[0]?.elsewhere).toMatchObject([
      { startLine: 4 },
    ]);
    expect(two.flows[0]?.steps[0]?.decisions).toBe(1);
  });

  it("are in the order of the page when several are in a slice", () => {
    const view = made([[step("s1", [a(1, 6)])]], { anchors: [[[6, 6]], [[2, 2]]] });
    expect(cardPlaces(view)).toEqual(["d2 s1-0 2", "d1 s1-0 6"]);
    expect(view.cards.map((card) => card.decisionId)).toEqual(["d2", "d1"]);
    expect(
      allSlices(view).flatMap((slice) =>
        [...slice.cards.values()].flat().map((card) => [card.view.decision.id, card.position]),
      ),
    ).toEqual([
      ["d2", 0],
      ["d1", 1],
    ]);
  });
});

describe("connectors", () => {
  it("name a step of another flow, and survive one that is not there", () => {
    const from = (id: string) => ({ from: { step: id, text: "calls", symbol: "x" } });
    const view = made([
      [step("s1", [a(1, 2)])],
      [step("s2", [a(3, 4)], from("s1")), step("s3", [a(5, 6)], from("s9"))],
    ]);
    expect(steps(view).map((one) => one.from)).toEqual([
      null,
      { step: { id: "s1", number: 1, title: "Title of s1" }, text: "calls", symbol: "x" },
      { step: null, text: "calls", symbol: "x" },
    ]);
  });
});

describe("threads", () => {
  const thread = (id: string, over: Partial<ReviewThread>) =>
    threadOf([commentOf("lena-b", "2026-11-24T10:00:00Z")], { id, path: "a.ts", ...over });

  it("are on their lines in slices; those without a line in a slice are kept", () => {
    const view = made([[step("s1", [a(1, 2), a(4, 6)])]], {
      threads: [
        thread("placed", { line: 4 }),
        thread("old", { side: "LEFT", line: 2 }),
        // Unchanged, and in no slice.
        thread("between", { line: 3 }),
        thread("outdated", { line: null, isOutdated: true }),
      ],
    });
    expect(slicesOf(view, "s1").map((slice) => slice.threadCount)).toEqual([1, 1]);
    expect(view.unplacedThreads.map((one) => one.id)).toEqual(["outdated", "between"]);
  });
});

describe("a place in the address", () => {
  const view = made(
    [[step("s1", [a(2, 2, { repeat: true })]), step("s2", [a(1, 2), a(4, 6)])]],
    { anchors: [[[2, 2]]] }, // in the repeat
  );
  const at = (path: string, number?: number, side: "LEFT" | "RIGHT" = "RIGHT") => {
    const place = placeOf(view, { path, line: number === undefined ? null : { side, number } });
    return place && [place.slice.key, place.card];
  };

  it("of an anchor is its card", () => {
    expect(at("a.ts", 2)).toEqual(["s1-0", 0]);
  });
  it("of another line is the slice that has it", () => {
    expect(at("a.ts", 2, "LEFT")).toEqual(["s2-0", null]);
    expect(at("a.ts", 6)).toEqual(["s2-1", null]);
    expect(at("gone.ts", 1, "LEFT")).toEqual(["g1-0", null]);
  });
  it("of a file is its first slice that is not a repeat", () => {
    expect(at("a.ts")).toEqual(["s2-0", null]);
    expect(at("pic.png")).toEqual(["g1-1", null]);
  });
  it("is nowhere when no slice has it", () => {
    expect([at("a.ts", 3), at("b.ts"), at("a.ts", 99)]).toEqual([null, null, null]);
  });
  it("can be a step", () => {
    expect(parseStepHash(stepHash("s 1:x"))).toBe("s 1:x");
    expect([parseStepHash("file:a.ts"), parseStepHash("step:")]).toEqual([null, null]);
  });
});
