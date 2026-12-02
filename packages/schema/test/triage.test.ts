import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ATTENTION_LABELS,
  ATTENTION_LEVELS,
  DECISION_IMPACTS,
  DECISION_KINDS,
  FILE_CATEGORIES,
  LIMITS,
  RISK_TIERS,
  WALKTHROUGH_ORDERINGS,
  formatPath,
  parseTriage,
  pyRepr,
  pyStr,
  triageSchema,
  type Triage,
} from "../src/index.ts";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");

/* eslint-disable @typescript-eslint/no-explicit-any -- tests edit raw JSON on purpose */
const sample = (): any => JSON.parse(read("fixtures/acme-shop-88/sift-triage.json"));

function problems(input: unknown): string[] {
  const result = parseTriage(input);
  return result.ok ? [] : result.problems;
}

describe("triageSchema", () => {
  it("accepts the sample triage", () => {
    const result = parseTriage(sample());
    if (!result.ok) throw new Error(result.problems.join("\n"));
    const triage: Triage = result.triage;
    expect(triage.schemaVersion).toBe(1);
    expect(triage.decisions).toHaveLength(6);
    expect(triage.walkthrough?.flows[0]?.steps[1]?.from?.symbol).toBe("FreeShippingBanner");
  });

  it("accepts the example in schema.md", () => {
    const doc = read("skills/sift-pr-triage/references/schema.md");
    const example = /## Example[\s\S]*?```json\n([\s\S]*?)\n```/.exec(doc)?.[1];
    expect(example).toBeDefined();
    expect(problems(JSON.parse(example as string))).toEqual([]);
  });

  it("accepts a triage without a walkthrough and with no decisions", () => {
    const triage = sample();
    delete triage.walkthrough;
    triage.decisions = [];
    expect(problems(triage)).toEqual([]);
  });

  it("accepts a slice that names a path alone", () => {
    const triage = sample();
    triage.walkthrough.supporting[0].slices.push({ path: "assets/logo.png" });
    triage.walkthrough.flows[0].steps[0].slices.push({
      path: "assets/logo.png",
      attention: "skim-or-skip",
    });
    expect(problems(triage)).toEqual([]);
  });

  it("returns a clean copy of the data", () => {
    const input = sample();
    expect(triageSchema.parse(input)).toEqual(input);
  });
});

describe("unknown fields are rejected at every level", () => {
  const places: [string, (t: any) => any][] = [
    ["top level", (t) => t],
    ["pr", (t) => t.pr],
    ["risk", (t) => t.risk],
    ["risk.reasons[0]", (t) => t.risk.reasons[0]],
    ["files[0]", (t) => t.files[0]],
    ["files[7].focus[0]", (t) => t.files[7].focus[0]],
    ["decisions[0]", (t) => t.decisions[0]],
    ["decisions[0].anchors[0]", (t) => t.decisions[0].anchors[0]],
    ["walkthrough", (t) => t.walkthrough],
    ["walkthrough.flows[0]", (t) => t.walkthrough.flows[0]],
    ["walkthrough.flows[0].steps[1]", (t) => t.walkthrough.flows[0].steps[1]],
    ["walkthrough.flows[0].steps[1].from", (t) => t.walkthrough.flows[0].steps[1].from],
    ["walkthrough.flows[0].steps[1].slices[0]", (t) => t.walkthrough.flows[0].steps[1].slices[0]],
    ["walkthrough.supporting[0]", (t) => t.walkthrough.supporting[0]],
    ["walkthrough.supporting[0].slices[0]", (t) => t.walkthrough.supporting[0].slices[0]],
  ];

  it.each(places)("%s", (where, pick) => {
    const triage = sample();
    pick(triage).surprise = true;
    expect(problems(triage)).toEqual([`${where}: unknown field 'surprise'`]);
  });
});

describe("length limits", () => {
  const fields: [keyof typeof LIMITS, string, (t: any, value: string) => void][] = [
    ["riskHeadline", "risk.headline", (t, v) => (t.risk.headline = v)],
    ["fileReason", "files[0].reason", (t, v) => (t.files[0].reason = v)],
    ["focusNote", "files[7].focus[0].note", (t, v) => (t.files[7].focus[0].note = v)],
    ["decisionTitle", "decisions[0].title", (t, v) => (t.decisions[0].title = v)],
    ["decisionDetail", "decisions[0].detail", (t, v) => (t.decisions[0].detail = v)],
    ["orderingNote", "walkthrough.orderingNote", (t, v) => (t.walkthrough.orderingNote = v)],
    ["flowTitle", "walkthrough.flows[0].title", (t, v) => (t.walkthrough.flows[0].title = v)],
    ["flowSummary", "walkthrough.flows[0].summary", (t, v) => (t.walkthrough.flows[0].summary = v)],
    [
      "stepTitle",
      "walkthrough.flows[0].steps[1].title",
      (t, v) => (t.walkthrough.flows[0].steps[1].title = v),
    ],
    [
      "stepNote",
      "walkthrough.flows[0].steps[1].note",
      (t, v) => (t.walkthrough.flows[0].steps[1].note = v),
    ],
    [
      "stepLayer",
      "walkthrough.flows[0].steps[1].layer",
      (t, v) => (t.walkthrough.flows[0].steps[1].layer = v),
    ],
    [
      "stepUntested",
      "walkthrough.flows[0].steps[1].untested",
      (t, v) => (t.walkthrough.flows[0].steps[1].untested = v),
    ],
    [
      "fromText",
      "walkthrough.flows[0].steps[1].from.text",
      (t, v) => (t.walkthrough.flows[0].steps[1].from.text = v),
    ],
    [
      "fromSymbol",
      "walkthrough.flows[0].steps[1].from.symbol",
      (t, v) => (t.walkthrough.flows[0].steps[1].from.symbol = v),
    ],
    [
      "sliceNote",
      "walkthrough.flows[0].steps[1].slices[0].note",
      (t, v) => (t.walkthrough.flows[0].steps[1].slices[0].note = v),
    ],
    [
      "sliceNote",
      "walkthrough.supporting[0].slices[0].note",
      (t, v) => (t.walkthrough.supporting[0].slices[0].note = v),
    ],
    [
      "supportingTitle",
      "walkthrough.supporting[0].title",
      (t, v) => (t.walkthrough.supporting[0].title = v),
    ],
    [
      "supportingNote",
      "walkthrough.supporting[0].note",
      (t, v) => (t.walkthrough.supporting[0].note = v),
    ],
  ];

  it("has a test for every text limit", () => {
    const tested = new Set(fields.map(([limit]) => limit));
    const textLimits = Object.keys(LIMITS).filter((name) => !name.startsWith("riskReasons"));
    expect([...tested].sort()).toEqual(textLimits.sort());
  });

  it.each(fields)("%s: %s", (limit, where, set) => {
    const max = LIMITS[limit];
    const atLimit = sample();
    set(atLimit, "x".repeat(max));
    expect(problems(atLimit)).toEqual([]);

    const over = sample();
    set(over, "x".repeat(max + 1));
    expect(problems(over)).toEqual([`${where} is ${max + 1} characters; keep it under ${max}`]);

    const blank = sample();
    set(blank, "   ");
    expect(problems(blank)).toEqual([`${where} must be a non-empty string`]);
  });

  it("counts an emoji as one character", () => {
    const triage = sample();
    triage.walkthrough.flows[0].steps[1].layer = "🚀".repeat(LIMITS.stepLayer);
    expect(problems(triage)).toEqual([]);
  });

  it("takes 2 to 5 reasons", () => {
    const reason = { text: "A reason.", direction: "raises" };
    for (const [count, ok] of [
      [1, false],
      [2, true],
      [5, true],
      [6, false],
    ] as const) {
      const triage = sample();
      triage.risk.reasons = Array.from({ length: count }, () => ({ ...reason }));
      expect(problems(triage)).toEqual(ok ? [] : ["risk.reasons must have 2 to 5 entries"]);
    }
  });
});

describe("enums", () => {
  const enums: [string, readonly string[], (t: any, value: string) => void][] = [
    ["risk.tier", RISK_TIERS, (t, v) => (t.risk.tier = v)],
    [
      "risk.reasons[0].direction",
      ["raises", "lowers"],
      (t, v) => (t.risk.reasons[0].direction = v),
    ],
    ["files[0].attention", ATTENTION_LEVELS, (t, v) => (t.files[0].attention = v)],
    ["files[0].category", FILE_CATEGORIES, (t, v) => (t.files[0].category = v)],
    ["files[7].focus[0].side", ["LEFT", "RIGHT"], (t, v) => (t.files[7].focus[0].side = v)],
    ["decisions[0].kind", DECISION_KINDS, (t, v) => (t.decisions[0].kind = v)],
    ["decisions[0].impact", DECISION_IMPACTS, (t, v) => (t.decisions[0].impact = v)],
    ["decisions[0].source", ["description", "code"], (t, v) => (t.decisions[0].source = v)],
    ["decisions[0].askOf", ["reviewer", "author"], (t, v) => (t.decisions[0].askOf = v)],
    ["decisions[0].status", ["open"], (t, v) => (t.decisions[0].status = v)],
    [
      "decisions[0].anchors[0].side",
      ["LEFT", "RIGHT"],
      (t, v) => (t.decisions[0].anchors[0].side = v),
    ],
    ["walkthrough.ordering", WALKTHROUGH_ORDERINGS, (t, v) => (t.walkthrough.ordering = v)],
    [
      "walkthrough.flows[0].steps[0].slices[0].attention",
      ATTENTION_LEVELS,
      (t, v) => (t.walkthrough.flows[0].steps[0].slices[0].attention = v),
    ],
    [
      "walkthrough.flows[0].steps[0].slices[0].side",
      ["LEFT", "RIGHT"],
      (t, v) => (t.walkthrough.flows[0].steps[0].slices[0].side = v),
    ],
  ];

  it.each(enums)("%s", (where, values, set) => {
    for (const value of values) {
      const triage = sample();
      set(triage, value);
      expect(problems(triage)).toEqual([]);
    }
    for (const bad of ["safe", "", "HIGH", values[0]?.toUpperCase() + "!"]) {
      const triage = sample();
      set(triage, bad);
      const found = problems(triage);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatch(new RegExp(`^${where.replace(/[[\].]/g, "\\$&")} must be `));
    }
  });

  it("has the same enum values as schema.md", () => {
    const doc = read("skills/sift-pr-triage/references/schema.md");
    const field = (name: string) => {
      const line = doc.split("\n").find((row) => row.trimStart().startsWith(`"${name}":`));
      return [...(line?.split("//")[0] ?? "").matchAll(/"([a-z0-9-]+)"/g)]
        .map((m) => m[1])
        .slice(1);
    };
    expect(field("tier")).toEqual([...RISK_TIERS]);
    expect(field("category")).toEqual([...FILE_CATEGORIES]);
    expect(field("kind")).toEqual([...DECISION_KINDS]);
    expect(field("impact")).toEqual([...DECISION_IMPACTS]);
    expect(field("ordering")).toEqual([...WALKTHROUGH_ORDERINGS]);
    // "attention" appears twice in schema.md, for files and for slices; the first is enough.
    expect(field("attention")).toEqual([...ATTENTION_LEVELS]);
  });
});

describe("other rules of a single field", () => {
  it("requires every field that schema.md does not mark optional", () => {
    const required: [string, (t: any) => any, string][] = [
      ["schemaVersion", (t) => t, "schemaVersion"],
      ["pr", (t) => t, "pr"],
      ["risk", (t) => t, "risk"],
      ["files", (t) => t, "files"],
      ["decisions", (t) => t, "decisions"],
      ["risk.sensitiveAreas", (t) => t.risk, "sensitiveAreas"],
      ["files[0].category", (t) => t.files[0], "category"],
      ["decisions[0].status", (t) => t.decisions[0], "status"],
      ["decisions[0].anchors[0].path", (t) => t.decisions[0].anchors[0], "path"],
      ["walkthrough.supporting", (t) => t.walkthrough, "supporting"],
      [
        "walkthrough.flows[0].steps[0].slices[0].attention",
        (t) => t.walkthrough.flows[0].steps[0].slices[0],
        "attention",
      ],
    ];
    for (const [where, pick, key] of required) {
      const triage = sample();
      Reflect.deleteProperty(pick(triage), key);
      const found = problems(triage);
      expect(found).toHaveLength(1);
      expect(found[0]?.startsWith(`${where} must `)).toBe(true);
    }
  });

  it("rejects null for an optional field", () => {
    const triage = sample();
    triage.walkthrough.flows[0].steps[0].layer = null;
    triage.files[0].focus = null;
    expect(problems(triage)).toEqual([
      "files[0].focus must be a list",
      "walkthrough.flows[0].steps[0].layer must be a non-empty string",
    ]);
  });

  it("checks line numbers", () => {
    const triage = sample();
    Object.assign(triage.decisions[0].anchors[0], { startLine: 0, endLine: 5.5 });
    Object.assign(triage.files[7].focus[0], { startLine: 15, endLine: 14 });
    expect(problems(triage)).toEqual([
      "files[7].focus[0].endLine must not be less than startLine",
      "decisions[0].anchors[0].startLine must be a whole number, 1 or higher",
      "decisions[0].anchors[0].endLine must be a whole number, 1 or higher",
    ]);
  });

  it("wants a slice's side and lines together or not at all", () => {
    const triage = sample();
    delete triage.walkthrough.flows[0].steps[0].slices[0].endLine;
    expect(problems(triage)).toEqual([
      "walkthrough.flows[0].steps[0].slices[0].endLine must be given together with the rest of side, startLine and endLine",
    ]);
  });

  it("rejects titles that ask a question", () => {
    const triage = sample();
    triage.decisions[0].title = "Is this right? ";
    triage.walkthrough.flows[0].steps[0].title = "What happens here?";
    expect(problems(triage)).toEqual([
      "decisions[0].title should state what the PR does, not ask a question",
      "walkthrough.flows[0].steps[0].title should state what happens, not ask a question",
    ]);
  });

  it("gives supporting slices no attention and no repeat", () => {
    const triage = sample();
    triage.walkthrough.supporting[0].slices[0].attention = "skim-or-skip";
    triage.walkthrough.supporting[0].slices[1].repeat = true;
    expect(problems(triage)).toEqual([
      "walkthrough.supporting[0].slices[0]: supporting slices take no attention; the UI shows them all as Skim/skip",
      "walkthrough.supporting[0].slices[1]: a supporting slice cannot be a repeat",
    ]);
  });
});

describe("labels and message helpers", () => {
  it("names the attention levels as the UI must show them", () => {
    expect(ATTENTION_LABELS).toEqual({
      "must-read": "Must read",
      "worth-a-look": "Worth a look",
      "skim-or-skip": "Skim/skip",
    });
  });

  it("prints values the way Python does", () => {
    expect(pyRepr("d1")).toBe("'d1'");
    expect(pyRepr("it's")).toBe('"it\'s"');
    expect(pyRepr("a\nb")).toBe("'a\\nb'");
    expect(pyRepr(undefined)).toBe("None");
    expect(pyRepr(null)).toBe("None");
    expect(pyRepr(true)).toBe("True");
    expect(pyRepr(55.5)).toBe("55.5");
    expect(pyRepr(["b", "a"])).toBe("['b', 'a']");
    expect(pyStr("plain")).toBe("plain");
    expect(pyStr(null)).toBe("None");
  });

  it("formats paths", () => {
    expect(formatPath([])).toBe("top level");
    expect(formatPath(["files", 0, "focus", 1, "note"])).toBe("files[0].focus[1].note");
  });
});
