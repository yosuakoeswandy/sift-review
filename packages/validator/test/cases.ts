// Cases for the agreement test: the valid sample triage, two more valid
// bases that cover what the sample lacks, and mutations that each break one
// rule. Every case is run through the reference validator and through
// validateTriage; both must report the same problems.

/* eslint-disable @typescript-eslint/no-explicit-any -- cases edit raw JSON on purpose */

import { readFileSync } from "node:fs";
import * as samples from "../../diff/test/samples.ts";

const read = (name: string) =>
  readFileSync(new URL(`../../../fixtures/acme-shop-88/${name}`, import.meta.url), "utf8");

const SAMPLE_DIFF = read("pr.diff");
const SAMPLE_TRIAGE: unknown = JSON.parse(read("sift-triage.json"));

export type BaseName = "sample" | "sample+binary" | "special";

export interface Base {
  diff: string;
  triage: () => any;
}

function clone(value: unknown): any {
  return JSON.parse(JSON.stringify(value));
}

/** A diff made of the special cases the sample lacks: deletion, renames, a binary file. */
const SPECIAL_DIFF =
  samples.DELETED_FILE +
  samples.PURE_RENAME +
  samples.BINARY_ADDED +
  samples.REMOVAL_ENDS_HUNK +
  samples.RENAME_WITH_CHANGES;

const SPECIAL_TRIAGE = {
  schemaVersion: 1,
  pr: {
    repo: "acme/shop",
    number: 91,
    title: "Retire the legacy total",
    headSha: "1111111111111111111111111111111111111111",
    baseRef: "main",
  },
  risk: {
    tier: "medium",
    headline: "Removes a total function that other code may still import.",
    reasons: [
      {
        text: "The legacy total function is deleted.",
        direction: "raises",
        paths: ["src/legacy.ts"],
      },
      { text: "The other changes are renames and one constant.", direction: "lowers" },
    ],
    sensitiveAreas: [],
  },
  files: [
    {
      path: "src/legacy.ts",
      attention: "worth-a-look",
      category: "logic",
      reason: "Deleted; check nothing still imports it.",
      focus: [{ side: "LEFT", startLine: 1, endLine: 3, note: "The removed function" }],
    },
    {
      path: "src/renamed.ts",
      attention: "skim-or-skip",
      category: "mechanical",
      reason: "Renamed without changes.",
    },
    {
      path: "assets/logo.png",
      attention: "skim-or-skip",
      category: "resource",
      reason: "New logo.",
    },
    {
      path: "src/keep.ts",
      attention: "must-read",
      category: "logic",
      reason: "One constant changes and two are removed.",
    },
    {
      path: "src/moved-to.ts",
      attention: "worth-a-look",
      category: "logic",
      reason: "Renamed, and floor now truncates.",
    },
  ],
  decisions: [
    {
      id: "d1",
      title: "The constant b changes from 2 to 20.",
      detail: "Not mentioned in the description.",
      kind: "behavior",
      impact: "high",
      source: "code",
      askOf: "author",
      status: "open",
      anchors: [{ path: "src/keep.ts", side: "RIGHT", startLine: 2, endLine: 2 }],
    },
    {
      id: "d2",
      title: "The legacy total function is removed outright.",
      detail: "The description says no caller is left.",
      kind: "scope",
      impact: "medium",
      source: "description",
      askOf: "reviewer",
      status: "open",
      anchors: [{ path: "src/legacy.ts", side: "LEFT", startLine: 1, endLine: 3 }],
    },
  ],
  walkthrough: {
    ordering: "fix-first",
    orderingNote: "The constants first, then the code that is removed and moved.",
    flows: [
      {
        id: "f1",
        title: "Constants and the legacy total",
        summary: "From the constants to the function that summed them.",
        steps: [
          {
            id: "s1",
            title: "The constant b changes and two constants go away",
            note: "The removal at the end of the hunk belongs to the last line before it.",
            slices: [
              {
                path: "src/keep.ts",
                side: "RIGHT",
                startLine: 1,
                endLine: 6,
                attention: "must-read",
              },
            ],
          },
          {
            id: "s2",
            title: "The legacy total is deleted and floor truncates",
            note: "A deleted file has no new side, so its slice is on the left.",
            from: {
              step: "s1",
              text: "The constants were summed by a function taking",
              symbol: "a",
            },
            slices: [
              {
                path: "src/legacy.ts",
                side: "LEFT",
                startLine: 1,
                endLine: 3,
                attention: "worth-a-look",
              },
              {
                path: "src/moved-to.ts",
                side: "RIGHT",
                startLine: 3,
                endLine: 7,
                attention: "worth-a-look",
              },
            ],
          },
        ],
      },
    ],
    supporting: [
      {
        id: "g1",
        title: "Files without lines",
        note: "A rename and an image.",
        slices: [{ path: "src/renamed.ts" }, { path: "assets/logo.png" }],
      },
    ],
  },
};

export const BASES: Record<BaseName, Base> = {
  /** fixtures/acme-shop-88 as it is. */
  sample: { diff: SAMPLE_DIFF, triage: () => clone(SAMPLE_TRIAGE) },
  /** The sample plus one binary file, classified and placed in a supporting group. */
  "sample+binary": {
    diff: SAMPLE_DIFF + samples.BINARY_ADDED,
    triage: () => {
      const t = clone(SAMPLE_TRIAGE);
      t.files.push({
        path: "assets/logo.png",
        attention: "skim-or-skip",
        category: "resource",
        reason: "New logo for the banner.",
      });
      t.walkthrough.supporting.push({
        id: "g4",
        title: "Logo",
        note: "A new image.",
        slices: [{ path: "assets/logo.png" }],
      });
      return t;
    },
  },
  special: { diff: SPECIAL_DIFF, triage: () => clone(SPECIAL_TRIAGE) },
};

/** Marks a case that both validators must accept. */
export const VALID = /^$/;

export interface Case {
  name: string;
  base: BaseName;
  mutate: (t: any) => void;
  /**
   * At least one reported problem must match: proof that the case breaks the
   * rule it names. VALID for a case that must be accepted.
   */
  expect: RegExp;
}

const long = (n: number) => "x".repeat(n);
const step = (t: any, flow: number, index: number) => t.walkthrough.flows[flow].steps[index];

function on(base: BaseName, rows: [string, (t: any) => void, RegExp][]): Case[] {
  return rows.map(([name, mutate, expect]) => ({ name, base, mutate, expect }));
}

export const CASES: Case[] = [
  // --- unknown fields, at every level -------------------------------------
  ...on("sample", [
    ["unknown field at the top level", (t) => (t.extra = 1), /^top level: unknown field 'extra'$/],
    ["unknown field in pr", (t) => (t.pr.url = "x"), /^pr: unknown field 'url'$/],
    ["unknown field in risk", (t) => (t.risk.score = 3), /^risk: unknown field 'score'$/],
    [
      "unknown field in a reason",
      (t) => (t.risk.reasons[0].weight = 1),
      /^risk\.reasons\[0\]: unknown field 'weight'$/,
    ],
    [
      "unknown field in a file",
      (t) => (t.files[0].lines = 3),
      /^files\[0\]: unknown field 'lines'$/,
    ],
    [
      "unknown field in a focus range",
      (t) => (t.files[7].focus[0].why = "x"),
      /^files\[7\]\.focus\[0\]: unknown field 'why'$/,
    ],
    [
      "unknown field in a decision",
      (t) => (t.decisions[0].owner = "x"),
      /^decisions\[0\]: unknown field 'owner'$/,
    ],
    [
      "unknown field in an anchor",
      (t) => (t.decisions[0].anchors[0].note = "x"),
      /^decisions\[0\]\.anchors\[0\]: unknown field 'note'$/,
    ],
    [
      "unknown field in the walkthrough",
      (t) => (t.walkthrough.title = "x"),
      /^walkthrough: unknown field 'title'$/,
    ],
    [
      "unknown field in a flow",
      (t) => (t.walkthrough.flows[0].note = "x"),
      /^walkthrough\.flows\[0\]: unknown field 'note'$/,
    ],
    [
      "unknown field in a step",
      (t) => (step(t, 0, 0).extra = "x"),
      /^walkthrough\.flows\[0\]\.steps\[0\]: unknown field 'extra'$/,
    ],
    [
      "unknown field in a connector",
      (t) => (step(t, 0, 1).from.extra = "x"),
      /steps\[1\]\.from: unknown field 'extra'$/,
    ],
    [
      "unknown field in a slice",
      (t) => (step(t, 0, 0).slices[0].extra = "x"),
      /steps\[0\]\.slices\[0\]: unknown field 'extra'$/,
    ],
    [
      "unknown field in a supporting group",
      (t) => (t.walkthrough.supporting[0].extra = "x"),
      /^walkthrough\.supporting\[0\]: unknown field 'extra'$/,
    ],
    [
      "unknown field in a supporting slice",
      (t) => (t.walkthrough.supporting[0].slices[0].extra = "x"),
      /supporting\[0\]\.slices\[0\]: unknown field 'extra'$/,
    ],
  ]),

  // --- schemaVersion and pr ------------------------------------------------
  ...on("sample", [
    ["schemaVersion 2", (t) => (t.schemaVersion = 2), /^schemaVersion must be 1$/],
    ["schemaVersion as text", (t) => (t.schemaVersion = "1"), /^schemaVersion must be 1$/],
    ["schemaVersion missing", (t) => delete t.schemaVersion, /^schemaVersion must be 1$/],
    ["pr.repo empty", (t) => (t.pr.repo = ""), /^pr\.repo must be a non-empty string$/],
    ["pr.title not text", (t) => (t.pr.title = 5), /^pr\.title must be a non-empty string$/],
    ["pr.headSha missing", (t) => delete t.pr.headSha, /^pr\.headSha must be a non-empty string$/],
    ["pr.baseRef blank", (t) => (t.pr.baseRef = "  "), /^pr\.baseRef must be a non-empty string$/],
    ["pr.number as text", (t) => (t.pr.number = "88"), /^pr\.number must be an integer$/],
    ["pr.number with a fraction", (t) => (t.pr.number = 88.5), /^pr\.number must be an integer$/],
    ["pr.number missing", (t) => delete t.pr.number, /^pr\.number must be an integer$/],
  ]),

  // --- risk ----------------------------------------------------------------
  ...on("sample", [
    [
      "risk.tier not a tier",
      (t) => (t.risk.tier = "critical"),
      /^risk\.tier must be one of \['high', 'low', 'medium'\]$/,
    ],
    ["risk.tier missing", (t) => delete t.risk.tier, /^risk\.tier must be one of/],
    [
      "risk.headline too long",
      (t) => (t.risk.headline = long(111)),
      /^risk\.headline is 111 characters; keep it under 110$/,
    ],
    [
      "risk.headline missing",
      (t) => delete t.risk.headline,
      /^risk\.headline must be a non-empty string$/,
    ],
    ["one reason", (t) => (t.risk.reasons.length = 1), /^risk\.reasons must have 2 to 5 entries$/],
    [
      "six reasons",
      (t) => t.risk.reasons.push(t.risk.reasons[0], t.risk.reasons[1]),
      /^risk\.reasons must have 2 to 5 entries$/,
    ],
    ["reasons missing", (t) => delete t.risk.reasons, /^risk\.reasons must have 2 to 5 entries$/],
    [
      "reasons not a list",
      (t) => (t.risk.reasons = {}),
      /^risk\.reasons must have 2 to 5 entries$/,
    ],
    [
      "reason text empty",
      (t) => (t.risk.reasons[1].text = ""),
      /^risk\.reasons\[1\]\.text must be a non-empty string$/,
    ],
    [
      "reason direction invalid",
      (t) => (t.risk.reasons[0].direction = "up"),
      /^risk\.reasons\[0\]\.direction must be 'raises' or 'lowers'$/,
    ],
    [
      "reason path not in the diff",
      (t) => (t.risk.reasons[0].paths = ["src/nope.ts"]),
      /^risk\.reasons\[0\]\.paths: src\/nope\.ts is not a file in the diff$/,
    ],
    [
      "sensitiveAreas not a list",
      (t) => (t.risk.sensitiveAreas = "payments"),
      /^risk\.sensitiveAreas must be a list \(it may be empty\)$/,
    ],
    [
      "sensitiveAreas missing",
      (t) => delete t.risk.sensitiveAreas,
      /^risk\.sensitiveAreas must be a list/,
    ],
  ]),

  // --- files -----------------------------------------------------------------
  ...on("sample", [
    ["files not a list", (t) => (t.files = {}), /^files must be a list$/],
    ["files missing", (t) => delete t.files, /^files must be a list$/],
    [
      "file path empty",
      (t) => (t.files[0].path = ""),
      /^files\[0\]\.path must be a non-empty string$/,
    ],
    [
      "file path missing",
      (t) => delete t.files[0].path,
      /^files\[0\]: None is not a file in the diff$/,
    ],
    [
      "file reason too long",
      (t) => (t.files[0].reason = long(241)),
      /^files\[0\]\.reason is 241 characters; keep it under 240$/,
    ],
    [
      "file reason missing",
      (t) => delete t.files[3].reason,
      /^files\[3\]\.reason must be a non-empty string$/,
    ],
    [
      "file listed twice",
      (t) => (t.files[1] = clone(t.files[0])),
      /^files\[1\]: docs\/pricing\.md is listed more than once$/,
    ],
    [
      "file not in the diff",
      (t) => (t.files[0].path = "docs/other.md"),
      /^files\[0\]: docs\/other\.md is not a file in the diff$/,
    ],
    [
      "file attention invalid",
      (t) => (t.files[0].attention = "safe"),
      /^files\[0\]\.attention must be one of \['must-read', 'skim-or-skip', 'worth-a-look'\]$/,
    ],
    [
      "file category invalid",
      (t) => (t.files[0].category = "code"),
      /^files\[0\]\.category must be one of \['config', 'data', /,
    ],
    [
      "file without an entry",
      (t) => t.files.pop(),
      /^files: src\/orders\/totals\.ts is in the diff but has no entry$/,
    ],
    [
      "focus note missing",
      (t) => delete t.files[7].focus[0].note,
      /^files\[7\]\.focus\[0\]\.note must be a non-empty string$/,
    ],
    [
      "focus note too long",
      (t) => (t.files[7].focus[0].note = long(121)),
      /^files\[7\]\.focus\[0\]\.note is 121 characters; keep it under 120$/,
    ],
    [
      "focus side invalid",
      (t) => (t.files[7].focus[0].side = "MIDDLE"),
      /^files\[7\]\.focus\[0\]\.side must be LEFT or RIGHT$/,
    ],
    [
      "focus side missing",
      (t) => delete t.files[7].focus[0].side,
      /^files\[7\]\.focus\[0\]\.side must be LEFT or RIGHT$/,
    ],
    [
      "focus line as text",
      (t) => (t.files[7].focus[0].startLine = "14"),
      /^files\[7\]\.focus\[0\] needs integer startLine <= endLine \(got '14'\.\.14\)$/,
    ],
    [
      "focus line zero",
      (t) => (t.files[7].focus[0].startLine = 0),
      /^files\[7\]\.focus\[0\] needs integer startLine <= endLine \(got 0\.\.14\)$/,
    ],
    [
      "focus start after end",
      (t) => (t.files[7].focus[0].startLine = 15),
      /^files\[7\]\.focus\[0\] needs integer startLine <= endLine \(got 15\.\.14\)$/,
    ],
    [
      "focus end missing",
      (t) => delete t.files[7].focus[0].endLine,
      /^files\[7\]\.focus\[0\] needs integer startLine <= endLine \(got 14\.\.None\)$/,
    ],
    [
      "focus lines outside the hunk",
      (t) => (t.files[7].focus[0].endLine = 40),
      /^files\[7\]\.focus\[0\]: RIGHT line\(s\) 18, 19, 20, 21, 22, 23\.\.\. of src\/config\/flags\.ts are not in the diff/,
    ],
    [
      "focus on the old side past the hunk",
      (t) => (t.files[7].focus[0] = { side: "LEFT", startLine: 12, endLine: 13, note: "x" }),
      /^files\[7\]\.focus\[0\]: LEFT line\(s\) 13 of src\/config\/flags\.ts are not in the diff/,
    ],
  ]),

  // --- decisions ---------------------------------------------------------------
  ...on("sample", [
    [
      "decisions not a list",
      (t) => (t.decisions = {}),
      /^decisions must be a list \(it may be empty\)$/,
    ],
    ["decisions missing", (t) => delete t.decisions, /^decisions must be a list/],
    [
      "decision id empty",
      (t) => (t.decisions[0].id = ""),
      /^decisions\[0\]\.id must be a non-empty string$/,
    ],
    [
      "decision title missing",
      (t) => delete t.decisions[0].title,
      /^decisions\[0\]\.title must be a non-empty string$/,
    ],
    [
      "decision title too long",
      (t) => (t.decisions[0].title = long(161)),
      /^decisions\[0\]\.title is 161 characters; keep it under 160$/,
    ],
    [
      "decision detail too long",
      (t) => (t.decisions[0].detail = long(401)),
      /^decisions\[0\]\.detail is 401 characters; keep it under 400$/,
    ],
    [
      "decision id used twice",
      (t) => (t.decisions[1].id = "d1"),
      /^decisions\[1\]\.id 'd1' is not unique$/,
    ],
    [
      "decision impact invalid",
      (t) => (t.decisions[5].impact = "tiny"),
      /^decisions\[5\]\.impact must be 'high', 'medium' or 'low'$/,
    ],
    [
      "decisions out of order",
      (t) => (t.decisions[0].impact = "low"),
      /^decisions\[1\]: decisions must be ordered by impact, high first; this 'high' one follows a lower one$/,
    ],
    [
      "decision kind invalid",
      (t) => (t.decisions[0].kind = "style"),
      /^decisions\[0\]\.kind must be one of \['architecture', 'behavior', /,
    ],
    [
      "decision source invalid",
      (t) => (t.decisions[0].source = "docs"),
      /^decisions\[0\]\.source must be 'description' or 'code'$/,
    ],
    [
      "decision askOf invalid",
      (t) => (t.decisions[0].askOf = "team"),
      /^decisions\[0\]\.askOf must be 'reviewer' or 'author'$/,
    ],
    [
      "description decision asked of the author",
      (t) => (t.decisions[0].askOf = "author"),
      /^decisions\[0\]: source 'description' pairs with askOf 'reviewer', and 'code' with 'author'$/,
    ],
    [
      "code decision asked of the reviewer",
      (t) => (t.decisions[1].askOf = "reviewer"),
      /^decisions\[1\]: source 'description' pairs with askOf 'reviewer'/,
    ],
    [
      "decision status not open",
      (t) => (t.decisions[0].status = "resolved"),
      /^decisions\[0\]\.status must be 'open'$/,
    ],
    [
      "decision title is a question",
      (t) => (t.decisions[0].title = "Is the subtotal compared before the discount?"),
      /^decisions\[0\]\.title should state what the PR does, not ask a question$/,
    ],
    [
      "decision without anchors",
      (t) => (t.decisions[0].anchors = []),
      /^decisions\[0\]\.anchors needs at least one entry$/,
    ],
    [
      "decision anchors missing",
      (t) => delete t.decisions[0].anchors,
      /^decisions\[0\]\.anchors needs at least one entry$/,
    ],
    [
      "two anchors of one decision close together",
      (t) =>
        t.decisions[0].anchors.push({
          path: "src/orders/totals.ts",
          side: "RIGHT",
          startLine: 58,
          endLine: 58,
        }),
      /^decisions\[0\]\.anchors\[1\] is within 5 lines of anchors\[0\] in src\/orders\/totals\.ts; merge them into one range$/,
    ],
    [
      "two decisions on one line",
      (t) => (t.decisions[2].anchors[0].startLine = 55),
      /^decisions\[2\]\.anchors\[0\]: RIGHT line 55 of src\/orders\/totals\.ts is already anchored by decision 'd1'; no two decisions may share a line$/,
    ],
    [
      "anchor file not in the diff",
      (t) => (t.decisions[0].anchors[0].path = "src/nope.ts"),
      /^decisions\[0\]\.anchors\[0\]: src\/nope\.ts is not a file in the diff$/,
    ],
    [
      "anchor side invalid",
      (t) => (t.decisions[0].anchors[0].side = "BOTH"),
      /^decisions\[0\]\.anchors\[0\]\.side must be LEFT or RIGHT$/,
    ],
    [
      "anchor line missing",
      (t) => delete t.decisions[0].anchors[0].startLine,
      /^decisions\[0\]\.anchors\[0\] needs integer startLine <= endLine \(got None\.\.55\)$/,
    ],
    [
      "anchor line with a fraction",
      (t) => (t.decisions[0].anchors[0].endLine = 55.5),
      /^decisions\[0\]\.anchors\[0\] needs integer startLine <= endLine \(got 55\.\.55\.5\)$/,
    ],
    [
      "anchor between two hunks",
      (t) =>
        (t.decisions[0].anchors[0] = {
          path: "src/orders/totals.ts",
          side: "RIGHT",
          startLine: 60,
          endLine: 60,
        }),
      /^decisions\[0\]\.anchors\[0\]: RIGHT line\(s\) 60 of src\/orders\/totals\.ts are not in the diff; anchor only lines shown in a hunk$/,
    ],
    [
      "decision on a skim-or-skip file",
      (t) =>
        t.decisions[5].anchors.push({
          path: "src/orders/totals.test.ts",
          side: "RIGHT",
          startLine: 38,
          endLine: 38,
        }),
      /^decisions\[5\]\.anchors\[2\]: src\/orders\/totals\.test\.ts carries a decision but is marked 'skim-or-skip'/,
    ],
  ]),

  // --- walkthrough: shape -------------------------------------------------------
  ...on("sample", [
    [
      "walkthrough not an object",
      (t) => (t.walkthrough = "none"),
      /^walkthrough must be an object; leave the field out when the PR does not need one$/,
    ],
    ["walkthrough left out", (t) => delete t.walkthrough, VALID],
    [
      "ordering invalid",
      (t) => (t.walkthrough.ordering = "random"),
      /^walkthrough\.ordering must be one of \['data-first', 'definition-first', 'entry-point-first', 'fix-first', 'other'\]$/,
    ],
    [
      "orderingNote too long",
      (t) => (t.walkthrough.orderingNote = long(141)),
      /^walkthrough\.orderingNote is 141 characters; keep it under 140$/,
    ],
    [
      "orderingNote missing",
      (t) => delete t.walkthrough.orderingNote,
      /^walkthrough\.orderingNote must be a non-empty string$/,
    ],
    [
      "no flows",
      (t) => (t.walkthrough.flows = []),
      /^walkthrough\.flows needs at least one flow; if nothing in the PR can be followed in order, leave walkthrough out$/,
    ],
    [
      "flows missing",
      (t) => delete t.walkthrough.flows,
      /^walkthrough\.flows needs at least one flow/,
    ],
    [
      "supporting not a list",
      (t) => (t.walkthrough.supporting = {}),
      /^walkthrough\.supporting must be a list \(it may be empty\)$/,
    ],
    [
      "supporting missing",
      (t) => delete t.walkthrough.supporting,
      /^walkthrough\.supporting must be a list/,
    ],
    [
      "flow not an object",
      (t) => t.walkthrough.flows.push("x"),
      /^walkthrough\.flows\[2\] must be an object$/,
    ],
    [
      "flow id missing",
      (t) => delete t.walkthrough.flows[1].id,
      /^walkthrough\.flows\[1\]\.id must be a non-empty string$/,
    ],
    [
      "flow title too long",
      (t) => (t.walkthrough.flows[0].title = long(61)),
      /^walkthrough\.flows\[0\]\.title is 61 characters; keep it under 60$/,
    ],
    [
      "flow summary too long",
      (t) => (t.walkthrough.flows[0].summary = long(201)),
      /^walkthrough\.flows\[0\]\.summary is 201 characters; keep it under 200$/,
    ],
    [
      "flow without steps",
      (t) => (t.walkthrough.flows[1].steps = []),
      /^walkthrough\.flows\[1\]\.steps needs at least one step$/,
    ],
    [
      "step not an object",
      (t) => t.walkthrough.flows[1].steps.push(5),
      /^walkthrough\.flows\[1\]\.steps\[1\] must be an object$/,
    ],
    [
      "step id empty",
      (t) => (step(t, 1, 0).id = ""),
      /^walkthrough\.flows\[1\]\.steps\[0\]\.id must be a non-empty string$/,
    ],
    [
      "step title too long",
      (t) => (step(t, 0, 0).title = long(111)),
      /steps\[0\]\.title is 111 characters; keep it under 110$/,
    ],
    [
      "step title is a question",
      (t) => (step(t, 0, 0).title = "Does the page show a banner?"),
      /steps\[0\]\.title should state what happens, not ask a question$/,
    ],
    [
      "step note missing",
      (t) => delete step(t, 0, 0).note,
      /steps\[0\]\.note must be a non-empty string$/,
    ],
    [
      "step note too long",
      (t) => (step(t, 0, 0).note = long(241)),
      /steps\[0\]\.note is 241 characters; keep it under 240$/,
    ],
    [
      "step layer too long",
      (t) => (step(t, 0, 0).layer = long(21)),
      /steps\[0\]\.layer is 21 characters; keep it under 20$/,
    ],
    [
      "step layer empty",
      (t) => (step(t, 0, 0).layer = ""),
      /steps\[0\]\.layer must be a non-empty string$/,
    ],
    [
      "step untested too long",
      (t) => (step(t, 0, 4).untested = long(201)),
      /steps\[4\]\.untested is 201 characters; keep it under 200$/,
    ],
    [
      "step without slices",
      (t) => (step(t, 0, 0).slices = []),
      /steps\[0\]\.slices needs at least one entry$/,
    ],
    [
      "step slices missing",
      (t) => delete step(t, 1, 0).slices,
      /flows\[1\]\.steps\[0\]\.slices needs at least one entry$/,
    ],
    [
      "slice not an object",
      (t) => step(t, 0, 0).slices.push("x"),
      /steps\[0\]\.slices\[1\] must be an object$/,
    ],
    [
      "slice path empty",
      (t) => (step(t, 0, 0).slices[0].path = ""),
      /steps\[0\]\.slices\[0\]\.path must be a non-empty string$/,
    ],
    [
      "slice note too long",
      (t) => (step(t, 0, 1).slices[1].note = long(161)),
      /steps\[1\]\.slices\[1\]\.note is 161 characters; keep it under 160$/,
    ],
    [
      "slice attention invalid",
      (t) => (step(t, 0, 0).slices[0].attention = "high"),
      /steps\[0\]\.slices\[0\]\.attention must be one of \['must-read', 'skim-or-skip', 'worth-a-look'\]$/,
    ],
    [
      "slice attention missing",
      (t) => delete step(t, 0, 2).slices[0].attention,
      /steps\[2\]\.slices\[0\]\.attention must be one of/,
    ],
    [
      "slice repeat false",
      (t) => (step(t, 0, 0).slices[0].repeat = false),
      /steps\[0\]\.slices\[0\]\.repeat may only be true; leave it out otherwise$/,
    ],
    [
      "connector not an object",
      (t) => (step(t, 0, 1).from = "s1"),
      /steps\[1\]\.from must be an object$/,
    ],
    [
      "connector text too long",
      (t) => (step(t, 0, 1).from.text = long(81)),
      /steps\[1\]\.from\.text is 81 characters; keep it under 80$/,
    ],
    [
      "connector text missing",
      (t) => delete step(t, 0, 1).from.text,
      /steps\[1\]\.from\.text must be a non-empty string$/,
    ],
    [
      "connector symbol too long",
      (t) => (step(t, 0, 1).from.symbol = long(61)),
      /steps\[1\]\.from\.symbol is 61 characters; keep it under 60$/,
    ],
    [
      "connector symbol missing",
      (t) => delete step(t, 0, 1).from.symbol,
      /steps\[1\]\.from\.symbol must be a non-empty string$/,
    ],
    [
      "supporting group not an object",
      (t) => t.walkthrough.supporting.push("x"),
      /^walkthrough\.supporting\[3\] must be an object$/,
    ],
    [
      "supporting group id empty",
      (t) => (t.walkthrough.supporting[0].id = ""),
      /^walkthrough\.supporting\[0\]\.id must be a non-empty string$/,
    ],
    [
      "supporting group title too long",
      (t) => (t.walkthrough.supporting[0].title = long(61)),
      /^walkthrough\.supporting\[0\]\.title is 61 characters; keep it under 60$/,
    ],
    [
      "supporting group note too long",
      (t) => (t.walkthrough.supporting[0].note = long(241)),
      /^walkthrough\.supporting\[0\]\.note is 241 characters; keep it under 240$/,
    ],
    [
      "supporting group without slices",
      (t) => (t.walkthrough.supporting[1].slices = []),
      /^walkthrough\.supporting\[1\]\.slices needs at least one entry$/,
    ],
    [
      "supporting slice with attention",
      (t) => (t.walkthrough.supporting[0].slices[0].attention = "skim-or-skip"),
      /supporting\[0\]\.slices\[0\]: supporting slices take no attention; the UI shows them all as Skim\/skip$/,
    ],
    [
      "supporting slice marked repeat",
      (t) => (t.walkthrough.supporting[2].slices[0].repeat = true),
      /supporting\[2\]\.slices\[0\]: a supporting slice cannot be a repeat$/,
    ],
    [
      "supporting slice repeat false",
      (t) => (t.walkthrough.supporting[2].slices[0].repeat = false),
      /supporting\[2\]\.slices\[0\]\.repeat may only be true; leave it out otherwise$/,
    ],
    [
      "supporting slice note too long",
      (t) => (t.walkthrough.supporting[2].slices[0].note = long(161)),
      /supporting\[2\]\.slices\[0\]\.note is 161 characters; keep it under 160$/,
    ],
  ]),

  // --- walkthrough: ids and connectors ---------------------------------------------
  ...on("sample", [
    [
      "step id used twice",
      (t) => (step(t, 0, 1).id = "s1"),
      /steps\[1\]\.id 's1' is not unique within the walkthrough$/,
    ],
    [
      "flow id used twice",
      (t) => (t.walkthrough.flows[1].id = "f1"),
      /^walkthrough\.flows\[1\]\.id 'f1' is not unique within the walkthrough$/,
    ],
    [
      "group id equal to a step id",
      (t) => (t.walkthrough.supporting[0].id = "s3"),
      /^walkthrough\.supporting\[0\]\.id 's3' is not unique within the walkthrough$/,
    ],
    [
      "connector names an unknown step",
      (t) => (step(t, 0, 1).from.step = "s9"),
      /steps\[1\]\.from\.step 's9' must be the id of an earlier step$/,
    ],
    [
      "connector names a later step",
      (t) => (step(t, 0, 1).from.step = "s3"),
      /steps\[1\]\.from\.step 's3' must be the id of an earlier step$/,
    ],
    [
      "connector names its own step",
      (t) => (step(t, 0, 1).from.step = "s2"),
      /steps\[1\]\.from\.step 's2' must be the id of an earlier step$/,
    ],
    [
      "connector step missing",
      (t) => delete step(t, 0, 1).from.step,
      /steps\[1\]\.from\.step None must be the id of an earlier step$/,
    ],
    [
      "connector symbol with a space",
      (t) => (step(t, 0, 4).from.symbol = "compute totals"),
      /steps\[4\]\.from\.symbol 'compute totals' must be a single identifier as written in the code, without spaces or parentheses$/,
    ],
    [
      "connector symbol with parentheses",
      (t) => (step(t, 0, 4).from.symbol = "freeShippingGap()"),
      /must be a single identifier as written in the code/,
    ],
    [
      "connector symbol in neither step",
      (t) => (step(t, 0, 1).from.symbol = "nowhereToBeFound"),
      /steps\[1\]\.from\.symbol 'nowhereToBeFound' does not appear in the slices of this step;/,
    ],
    [
      "connector symbol only in this step",
      (t) => (step(t, 0, 1).from.symbol = "useTranslation"),
      /steps\[1\]\.from\.symbol 'useTranslation' does not appear in the slices of step 's1';/,
    ],
    [
      "connector symbol only as part of a longer word",
      (t) => (step(t, 0, 1).from.symbol = "Banner"),
      /steps\[1\]\.from\.symbol 'Banner' does not appear in the slices of this step;/,
    ],
  ]),

  // --- walkthrough: slices against the diff ------------------------------------------
  ...on("sample", [
    [
      "slice file not in the diff",
      (t) => (step(t, 0, 0).slices[0].path = "src/nope.ts"),
      /steps\[0\]\.slices\[0\]: src\/nope\.ts is not a file in the diff$/,
    ],
    [
      "slice path missing",
      (t) => delete step(t, 0, 0).slices[0].path,
      /steps\[0\]\.slices\[0\]: None is not a file in the diff$/,
    ],
    [
      "slice side missing",
      (t) => delete step(t, 0, 0).slices[0].side,
      /steps\[0\]\.slices\[0\]\.side must be LEFT or RIGHT$/,
    ],
    [
      "slice with the path alone on a file that has lines",
      (t) =>
        (step(t, 0, 2).slices[0] = {
          path: "src/checkout/ShippingRow.tsx",
          attention: "worth-a-look",
        }),
      /steps\[2\]\.slices\[0\]\.side must be LEFT or RIGHT$/,
    ],
    [
      "slice start after end",
      (t) => (step(t, 0, 0).slices[0].startLine = 30),
      /steps\[0\]\.slices\[0\] needs integer startLine <= endLine \(got 30\.\.21\)$/,
    ],
    [
      "slice end missing",
      (t) => delete step(t, 0, 0).slices[0].endLine,
      /steps\[0\]\.slices\[0\] needs integer startLine <= endLine \(got 12\.\.None\)$/,
    ],
    [
      "slice runs past its hunk",
      (t) => (step(t, 0, 0).slices[0].endLine = 30),
      /steps\[0\]\.slices\[0\]: RIGHT line\(s\) 22, 23, 24, 25, 26, 27\.\.\. of src\/checkout\/CheckoutPage\.tsx are not in the diff/,
    ],
    [
      "slice bridges two hunks",
      (t) =>
        (step(t, 1, 0).slices = [
          {
            path: "src/invoices/renderInvoice.ts",
            side: "RIGHT",
            startLine: 6,
            endLine: 21,
            attention: "must-read",
          },
        ]),
      /flows\[1\]\.steps\[0\]\.slices\[0\]: RIGHT line\(s\) 13, 14, 15, 16 of src\/invoices\/renderInvoice\.ts are not in the diff/,
    ],
    [
      "supporting slice runs past its hunk",
      (t) => (t.walkthrough.supporting[2].slices[0].endLine = 20),
      /supporting\[2\]\.slices\[0\]: RIGHT line\(s\) 11, 12, 13, 14, 15, 16\.\.\. of docs\/pricing\.md are not in the diff/,
    ],
  ]),

  // --- walkthrough: coverage, repeats, attention, decisions ---------------------------
  ...on("sample", [
    [
      "the same lines in two slices of one step",
      (t) => step(t, 0, 0).slices.push(clone(step(t, 0, 0).slices[0])),
      /steps\[0\]\.slices\[1\] overlaps walkthrough\.flows\[0\]\.steps\[0\]\.slices\[0\] at LEFT line 11 of src\/checkout\/CheckoutPage\.tsx;/,
    ],
    [
      "the same lines in two steps without repeat",
      (t) => delete step(t, 0, 5).slices[2].repeat,
      /steps\[5\]\.slices\[2\] overlaps walkthrough\.flows\[0\]\.steps\[3\]\.slices\[0\] at RIGHT line 37 of src\/orders\/totals\.ts;/,
    ],
    [
      "a supporting slice overlaps a step slice",
      (t) => (t.walkthrough.supporting[0].slices[2].endLine = 4),
      /supporting\[0\]\.slices\[2\] overlaps walkthrough\.flows\[0\]\.steps\[1\]\.slices\[0\] at RIGHT line 4 of src\/checkout\/FreeShippingBanner\.tsx;/,
    ],
    // schema.md says context lines may be in any number of slices; the reference validator rejects it.
    [
      "two slices share an unchanged line",
      (t) => (step(t, 0, 5).slices[1].endLine = 10),
      /steps\[5\]\.slices\[1\] overlaps walkthrough\.flows\[0\]\.steps\[5\]\.slices\[0\] at LEFT line 6 of src\/config\/flags\.ts;/,
    ],
    [
      "added lines in no slice",
      (t) => t.walkthrough.supporting.splice(1, 1),
      /^walkthrough: RIGHT line\(s\) 6-8 of locales\/de\.json are changed but not in any slice; place them in a step or a supporting group$/,
    ],
    [
      "a slice shrunk off its last added line",
      (t) => (step(t, 0, 4).slices[2].endLine = 63),
      /^walkthrough: RIGHT line\(s\) 64 of src\/orders\/totals\.ts are changed but not in any slice;/,
    ],
    [
      "removed lines in no slice",
      (t) =>
        step(t, 0, 2).slices.splice(
          0,
          1,
          {
            path: "src/checkout/ShippingRow.tsx",
            side: "RIGHT",
            startLine: 9,
            endLine: 15,
            attention: "worth-a-look",
          },
          {
            path: "src/checkout/ShippingRow.tsx",
            side: "RIGHT",
            startLine: 17,
            endLine: 18,
            attention: "worth-a-look",
          },
        ),
      /^walkthrough: LEFT line\(s\) 15-16 of src\/checkout\/ShippingRow\.tsx are changed but not in any slice;/,
    ],
    [
      "repeat across two slices",
      (t) => Object.assign(step(t, 0, 5).slices[2], { startLine: 41, endLine: 42 }),
      /steps\[5\]\.slices\[2\]: a repeat must lie inside a single non-repeat slice$/,
    ],
    [
      "repeat of lines no slice holds",
      (t) => Object.assign(step(t, 0, 5).slices[2], { startLine: 33, endLine: 34 }),
      /steps\[5\]\.slices\[2\]: a repeat must lie inside a single non-repeat slice$/,
    ],
    [
      "repeat in the step that already shows the lines",
      (t) =>
        step(t, 0, 3).slices.push({
          path: "src/orders/totals.ts",
          side: "RIGHT",
          startLine: 38,
          endLine: 38,
          attention: "must-read",
          repeat: true,
        }),
      /steps\[3\]\.slices\[4\]: repeats lines already shown in the same step; a repeat belongs to a different step than the slice it comes from$/,
    ],
    [
      "file attention below its slices",
      (t) => (t.files[10].attention = "worth-a-look"),
      /^files: src\/orders\/totals\.ts is 'worth-a-look' but its slices in flows go up to 'must-read'; a file takes the highest attention of its slices$/,
    ],
    [
      "file attention above its slices",
      (t) => (t.files[4].attention = "must-read"),
      /^files: src\/checkout\/CheckoutPage\.tsx is 'must-read' but its slices in flows go up to 'worth-a-look';/,
    ],
    [
      "slice attention above its file",
      (t) => (step(t, 0, 0).slices[0].attention = "must-read"),
      /^files: src\/checkout\/CheckoutPage\.tsx is 'worth-a-look' but its slices in flows go up to 'must-read';/,
    ],
    [
      "file with only supporting slices not skim-or-skip",
      (t) => (t.files[1].attention = "worth-a-look"),
      /^files: locales\/de\.json is 'worth-a-look' but all of its slices are in supporting groups; a file takes the highest attention of its slices$/,
    ],
    [
      "decision anchor only in a supporting group",
      (t) =>
        (t.decisions[2].anchors[0] = {
          path: "src/orders/totals.ts",
          side: "RIGHT",
          startLine: 1,
          endLine: 1,
        }),
      /^decisions\[2\]\.anchors\[0\]: RIGHT lines 1-1 of src\/orders\/totals\.ts are not inside a single slice of a step; widen a slice or add a repeat slice in the step this decision belongs to$/,
    ],
    [
      "decision anchor across two slices",
      (t) =>
        (t.decisions[2].anchors[0] = {
          path: "src/orders/totals.ts",
          side: "RIGHT",
          startLine: 41,
          endLine: 42,
        }),
      /^decisions\[2\]\.anchors\[0\]: RIGHT lines 41-42 of src\/orders\/totals\.ts are not inside a single slice of a step;/,
    ],
    [
      "decision anchor on context lines no slice holds",
      (t) =>
        (t.decisions[2].anchors[0] = {
          path: "src/orders/totals.ts",
          side: "RIGHT",
          startLine: 33,
          endLine: 33,
        }),
      /^decisions\[2\]\.anchors\[0\]: RIGHT lines 33-33 of src\/orders\/totals\.ts are not inside a single slice of a step;/,
    ],
    [
      "decision anchor brought into a step by a repeat",
      (t) => {
        t.decisions[2].anchors[0] = {
          path: "src/orders/totals.ts",
          side: "RIGHT",
          startLine: 2,
          endLine: 2,
        };
        step(t, 0, 4).slices.push({
          path: "src/orders/totals.ts",
          side: "RIGHT",
          startLine: 1,
          endLine: 3,
          attention: "skim-or-skip",
          repeat: true,
        });
      },
      VALID,
    ],
  ]),

  // --- files with no lines in the diff ------------------------------------------------
  ...on("sample+binary", [
    ["binary file: unchanged base", () => undefined, VALID],
    [
      "binary file: slice gives a line range",
      (t) =>
        Object.assign(t.walkthrough.supporting[3].slices[0], {
          side: "RIGHT",
          startLine: 1,
          endLine: 1,
        }),
      /supporting\[3\]\.slices\[0\]: assets\/logo\.png has no lines in the diff \(binary or rename only\); give the path alone$/,
    ],
    [
      "binary file: no slice",
      (t) => t.walkthrough.supporting.pop(),
      /^walkthrough: assets\/logo\.png has no slice; a file without diff lines still needs one slice naming its path$/,
    ],
    [
      "binary file: no entry in files",
      (t) => t.files.pop(),
      /^files: assets\/logo\.png is in the diff but has no entry$/,
    ],
    [
      "binary file: slice in a step",
      (t) => {
        t.walkthrough.supporting.pop();
        step(t, 1, 0).slices.push({ path: "assets/logo.png", attention: "skim-or-skip" });
      },
      VALID,
    ],
    [
      "binary file: step slice above the file's attention",
      (t) => {
        t.walkthrough.supporting.pop();
        step(t, 1, 0).slices.push({ path: "assets/logo.png", attention: "worth-a-look" });
      },
      /^files: assets\/logo\.png is 'skim-or-skip' but its slices in flows go up to 'worth-a-look';/,
    ],
    [
      "binary file: decision anchor",
      (t) =>
        t.decisions[5].anchors.push({
          path: "assets/logo.png",
          side: "RIGHT",
          startLine: 1,
          endLine: 1,
        }),
      /^decisions\[5\]\.anchors\[2\]: RIGHT line\(s\) 1 of assets\/logo\.png are not in the diff; anchor only lines shown in a hunk$/,
    ],
    [
      "binary file: focus range",
      (t) => (t.files[11].focus = [{ side: "RIGHT", startLine: 1, endLine: 2, note: "x" }]),
      /^files\[11\]\.focus\[0\]: RIGHT line\(s\) 1, 2 of assets\/logo\.png are not in the diff/,
    ],
  ]),

  // --- deleted and renamed files, old-side ranges ------------------------------------
  ...on("special", [
    ["special files: unchanged base", () => undefined, VALID],
    [
      "old-side slice past the end of a deleted file",
      (t) => (step(t, 0, 1).slices[0].endLine = 5),
      /steps\[1\]\.slices\[0\]: LEFT line\(s\) 4, 5 of src\/legacy\.ts are not in the diff; anchor only lines shown in a hunk$/,
    ],
    [
      "new-side slice on a deleted file",
      (t) => (step(t, 0, 1).slices[0].side = "RIGHT"),
      /steps\[1\]\.slices\[0\]: RIGHT line\(s\) 1, 2, 3 of src\/legacy\.ts are not in the diff/,
    ],
    [
      "deleted file in no slice",
      (t) => step(t, 0, 1).slices.shift(),
      /^walkthrough: LEFT line\(s\) 1-3 of src\/legacy\.ts are changed but not in any slice;/,
    ],
    [
      "removal at the end of a hunk left out",
      (t) => (step(t, 0, 0).slices[0].endLine = 5),
      /^walkthrough: LEFT line\(s\) 7-8 of src\/keep\.ts are changed but not in any slice;/,
    ],
    [
      "old-side and new-side slices on the same lines",
      (t) =>
        step(t, 0, 0).slices.push({
          path: "src/keep.ts",
          side: "LEFT",
          startLine: 7,
          endLine: 8,
          attention: "must-read",
        }),
      /steps\[0\]\.slices\[1\] overlaps walkthrough\.flows\[0\]\.steps\[0\]\.slices\[0\] at LEFT line 7 of src\/keep\.ts;/,
    ],
    [
      "old-side anchor past the end of a deleted file",
      (t) => (t.decisions[1].anchors[0].endLine = 4),
      /^decisions\[1\]\.anchors\[0\]: LEFT line\(s\) 4 of src\/legacy\.ts are not in the diff/,
    ],
    [
      "old-side focus past the end of a deleted file",
      (t) => (t.files[0].focus[0].endLine = 9),
      /^files\[0\]\.focus\[0\]: LEFT line\(s\) 4, 5, 6, 7, 8, 9 of src\/legacy\.ts are not in the diff/,
    ],
    [
      "renamed file listed under its old path",
      (t) => (t.files[1].path = "src/before.ts"),
      /^files: src\/renamed\.ts is in the diff but has no entry$/,
    ],
    [
      "pure rename: slice gives a line range",
      (t) =>
        Object.assign(t.walkthrough.supporting[0].slices[0], {
          side: "RIGHT",
          startLine: 1,
          endLine: 1,
        }),
      /supporting\[0\]\.slices\[0\]: src\/renamed\.ts has no lines in the diff \(binary or rename only\); give the path alone$/,
    ],
    [
      "pure rename: no slice",
      (t) => t.walkthrough.supporting[0].slices.shift(),
      /^walkthrough: src\/renamed\.ts has no slice; a file without diff lines still needs one slice naming its path$/,
    ],
    [
      "rename with changes: slice under the old path",
      (t) => (step(t, 0, 1).slices[1].path = "src/moved-from.ts"),
      /steps\[1\]\.slices\[1\]: src\/moved-from\.ts is not a file in the diff$/,
    ],
    [
      "connector symbol on the old side only",
      (t) => (step(t, 0, 1).from.symbol = "legacyTotal"),
      /steps\[1\]\.from\.symbol 'legacyTotal' does not appear in the slices of step 's1';/,
    ],
    [
      "decision on the old side outside its slice",
      (t) => {
        step(t, 0, 1).slices[0].endLine = 2;
        step(t, 0, 1).slices.push({
          path: "src/legacy.ts",
          side: "LEFT",
          startLine: 3,
          endLine: 3,
          attention: "skim-or-skip",
        });
      },
      /^decisions\[1\]\.anchors\[0\]: LEFT lines 1-3 of src\/legacy\.ts are not inside a single slice of a step;/,
    ],
    ["no walkthrough on the special files", (t) => delete t.walkthrough, VALID],
  ]),
];

/**
 * One pattern per `err(...)` call in the reference validator, in source
 * order. The agreement test checks that this list has as many entries as the
 * script has calls, and that every pattern is hit by at least one case.
 */
export const REFERENCE_CHECKS: RegExp[] = [
  // check_walkthrough
  /^walkthrough must be an object; leave the field out/,
  /^walkthrough\.ordering must be one of/,
  /^walkthrough\.flows needs at least one flow/,
  /^walkthrough\.supporting must be a list/,
  /is not unique within the walkthrough$/,
  /\.slices needs at least one entry$/,
  /\.slices\[\d+\] must be an object$/,
  /\.slices\[\d+\]\.attention must be one of/,
  /supporting slices take no attention/,
  /\.repeat may only be true; leave it out otherwise$/,
  /a supporting slice cannot be a repeat$/,
  /\.slices\[\d+\]: .+ is not a file in the diff$/,
  /has no lines in the diff \(binary or rename only\); give the path alone$/,
  /^walkthrough\.flows\[\d+\] must be an object$/,
  /\.steps needs at least one step$/,
  /\.steps\[\d+\] must be an object$/,
  /\.title should state what happens, not ask a question$/,
  /\.from must be an object$/,
  /\.from\.step .+ must be the id of an earlier step$/,
  /must be a single identifier as written in the code/,
  /does not appear in the slices of/,
  /^walkthrough\.supporting\[\d+\] must be an object$/,
  / overlaps .+ at (LEFT|RIGHT) line \d+ of /,
  /are changed but not in any slice/,
  /has no slice; a file without diff lines still needs one slice naming its path$/,
  /a repeat must lie inside a single non-repeat slice$/,
  /repeats lines already shown in the same step/,
  /a file takes the highest attention of its slices$/,
  /are not inside a single slice of a step/,
  // main: helpers
  /must be a non-empty string$/,
  /is \d+ characters; keep it under \d+$/,
  /\.side must be LEFT or RIGHT$/,
  /needs integer startLine <= endLine \(got .+\)$/,
  /are not in the diff; anchor only lines shown in a hunk$/,
  /: unknown field '.+'$/,
  // main: top level, pr, risk
  /^schemaVersion must be 1$/,
  /^pr\.number must be an integer$/,
  /^risk\.tier must be one of/,
  /^risk\.reasons must have 2 to 5 entries$/,
  /^risk\.reasons\[\d+\]\.direction must be 'raises' or 'lowers'$/,
  /^risk\.reasons\[\d+\]\.paths: .+ is not a file in the diff$/,
  /^risk\.sensitiveAreas must be a list/,
  // main: files
  /^files must be a list$/,
  /is listed more than once$/,
  /^files\[\d+\]: .+ is not a file in the diff$/,
  /^files\[\d+\]\.attention must be one of/,
  /^files\[\d+\]\.category must be one of/,
  /is in the diff but has no entry$/,
  // main: decisions
  /^decisions must be a list/,
  /^decisions\[\d+\]\.id .+ is not unique$/,
  /\.impact must be 'high', 'medium' or 'low'$/,
  /decisions must be ordered by impact, high first/,
  /^decisions\[\d+\]\.kind must be one of/,
  /\.source must be 'description' or 'code'$/,
  /\.askOf must be 'reviewer' or 'author'$/,
  /source 'description' pairs with askOf 'reviewer', and 'code' with 'author'$/,
  /\.status must be 'open'$/,
  /\.title should state what the PR does, not ask a question$/,
  /\.anchors needs at least one entry$/,
  /is within 5 lines of anchors\[\d+\]/,
  /is already anchored by decision/,
  /^decisions\[\d+\]\.anchors\[\d+\]: .+ is not a file in the diff$/,
  /carries a decision but is marked 'skim-or-skip'/,
];
