// The Zod schema for sift-triage.json version 1.
//
// It checks everything that can be decided from one field or one object:
// types, enums, length limits, list sizes, unknown fields. Rules that relate
// two parts of the file, or the file to its diff, live in @sift/validator.
//
// Error messages are written as the text that follows the field's path
// (see formatIssue in messages.ts) and match the reference validator's wording.

import { z } from "zod";
import {
  ATTENTION_LEVELS,
  DECISION_ASK_OF,
  DECISION_IMPACTS,
  DECISION_KINDS,
  DECISION_SOURCES,
  DIFF_SIDES,
  FILE_CATEGORIES,
  LIMITS,
  RISK_DIRECTIONS,
  RISK_TIERS,
  SCHEMA_VERSION,
  WALKTHROUGH_ORDERINGS,
} from "./constants.ts";
import { mustBeOneOf, pyRepr } from "./messages.ts";

const NON_EMPTY = "must be a non-empty string";
const AN_OBJECT = "must be an object";
const LINE_NUMBER = "must be a whole number, 1 or higher";

/** Length as the reference validator counts it: Unicode code points. */
function codePoints(value: string): number {
  let n = 0;
  for (const _ of value) n++;
  return n;
}

/**
 * A plain-text string that must not be blank.
 * @param max      longest allowed length in code points
 * @param question message used when the text ends in a question mark; titles state, they do not ask
 */
function text(max?: number, question?: string) {
  return z.string({ error: NON_EMPTY }).check((ctx) => {
    const value = ctx.value;
    if (value.trim() === "") {
      ctx.issues.push({ code: "custom", message: NON_EMPTY, input: value, continue: true });
    } else if (max !== undefined && codePoints(value) > max) {
      ctx.issues.push({
        code: "custom",
        message: `is ${codePoints(value)} characters; keep it under ${max}`,
        input: value,
        continue: true,
      });
    }
    if (question !== undefined && value.trimEnd().endsWith("?")) {
      ctx.issues.push({ code: "custom", message: question, input: value, continue: true });
    }
  });
}

function oneOf<const T extends readonly [string, ...string[]]>(values: T, message?: string) {
  return z.enum(values, { error: message ?? mustBeOneOf(values) });
}

const side = oneOf(DIFF_SIDES, "must be LEFT or RIGHT");
const lineNumber = z.int({ error: LINE_NUMBER }).min(1, { error: LINE_NUMBER });
const attention = oneOf(ATTENTION_LEVELS);

interface MaybeRange {
  side?: unknown;
  startLine?: unknown;
  endLine?: unknown;
}

/** startLine and endLine are inclusive and may be equal. */
function checkRangeOrder(ctx: z.core.ParsePayload<MaybeRange>): void {
  const { startLine, endLine } = ctx.value;
  if (typeof startLine === "number" && typeof endLine === "number" && endLine < startLine) {
    ctx.issues.push({
      code: "custom",
      message: "must not be less than startLine",
      input: endLine,
      path: ["endLine"],
    });
  }
}

/** A slice names a line range, or the path alone for a file with no lines in the diff. */
function checkRangeComplete(ctx: z.core.ParsePayload<MaybeRange>): void {
  const given = (["side", "startLine", "endLine"] as const).filter(
    (key) => ctx.value[key] !== undefined,
  );
  if (given.length > 0 && given.length < 3) {
    const missing = (["side", "startLine", "endLine"] as const).find(
      (key) => ctx.value[key] === undefined,
    );
    ctx.issues.push({
      code: "custom",
      message: "must be given together with the rest of side, startLine and endLine",
      input: undefined,
      path: [missing ?? "side"],
    });
  }
}

// ---------------------------------------------------------------------------
// pr, risk, files, decisions

export const triagePrSchema = z.strictObject(
  {
    repo: text(),
    number: z.int({ error: "must be an integer" }),
    title: text(),
    headSha: text(),
    baseRef: text(),
  },
  { error: AN_OBJECT },
);

export const riskReasonSchema = z.strictObject(
  {
    text: text(),
    direction: oneOf(RISK_DIRECTIONS, "must be 'raises' or 'lowers'"),
    paths: z.array(text(), { error: "must be a list of file paths" }).optional(),
  },
  { error: AN_OBJECT },
);

const REASON_COUNT = `must have ${LIMITS.riskReasonsMin} to ${LIMITS.riskReasonsMax} entries`;

export const riskSchema = z.strictObject(
  {
    tier: oneOf(RISK_TIERS),
    headline: text(LIMITS.riskHeadline),
    reasons: z
      .array(riskReasonSchema, { error: REASON_COUNT })
      .min(LIMITS.riskReasonsMin, { error: REASON_COUNT })
      .max(LIMITS.riskReasonsMax, { error: REASON_COUNT }),
    sensitiveAreas: z.array(text(), { error: "must be a list (it may be empty)" }),
  },
  { error: AN_OBJECT },
);

export const fileFocusSchema = z
  .strictObject(
    {
      side,
      startLine: lineNumber,
      endLine: lineNumber,
      note: text(LIMITS.focusNote),
    },
    { error: AN_OBJECT },
  )
  .check(checkRangeOrder);

export const triageFileSchema = z.strictObject(
  {
    path: text(),
    attention,
    category: oneOf(FILE_CATEGORIES),
    reason: text(LIMITS.fileReason),
    focus: z.array(fileFocusSchema, { error: "must be a list" }).optional(),
  },
  { error: AN_OBJECT },
);

export const decisionAnchorSchema = z
  .strictObject(
    {
      path: text(),
      side,
      startLine: lineNumber,
      endLine: lineNumber,
    },
    { error: AN_OBJECT },
  )
  .check(checkRangeOrder);

const ANCHOR_COUNT = "needs at least one entry";

export const decisionSchema = z.strictObject(
  {
    id: text(),
    title: text(LIMITS.decisionTitle, "should state what the PR does, not ask a question"),
    detail: text(LIMITS.decisionDetail),
    kind: oneOf(DECISION_KINDS),
    impact: oneOf(DECISION_IMPACTS, "must be 'high', 'medium' or 'low'"),
    source: oneOf(DECISION_SOURCES, "must be 'description' or 'code'"),
    askOf: oneOf(DECISION_ASK_OF, "must be 'reviewer' or 'author'"),
    status: z.literal("open", { error: "must be 'open'" }),
    anchors: z.array(decisionAnchorSchema, { error: ANCHOR_COUNT }).min(1, { error: ANCHOR_COUNT }),
  },
  { error: AN_OBJECT },
);

// ---------------------------------------------------------------------------
// walkthrough

const SLICE_COUNT = "needs at least one entry";

/** A slice inside a step of a flow. */
export const flowSliceSchema = z
  .strictObject(
    {
      path: text(),
      side: side.optional(),
      startLine: lineNumber.optional(),
      endLine: lineNumber.optional(),
      attention,
      note: text(LIMITS.sliceNote).optional(),
      repeat: z.literal(true, { error: "may only be true; leave it out otherwise" }).optional(),
    },
    { error: AN_OBJECT },
  )
  .check(checkRangeOrder, checkRangeComplete);

/** A slice inside a supporting group: no attention, never a repeat. */
export const supportingSliceSchema = z
  .strictObject(
    {
      path: text(),
      side: side.optional(),
      startLine: lineNumber.optional(),
      endLine: lineNumber.optional(),
      note: text(LIMITS.sliceNote).optional(),
      attention: z
        .never({
          error: ": supporting slices take no attention; the UI shows them all as Skim/skip",
        })
        .optional(),
      repeat: z
        .never({
          error: (issue) =>
            issue.input === true
              ? ": a supporting slice cannot be a repeat"
              : "may only be true; leave it out otherwise",
        })
        .optional(),
    },
    { error: AN_OBJECT },
  )
  .check(checkRangeOrder, checkRangeComplete);

export const stepFromSchema = z.strictObject(
  {
    step: z.string({
      error: (issue) => `${pyRepr(issue.input)} must be the id of an earlier step`,
    }),
    text: text(LIMITS.fromText),
    symbol: text(LIMITS.fromSymbol),
  },
  { error: AN_OBJECT },
);

export const walkthroughStepSchema = z.strictObject(
  {
    id: text(),
    title: text(LIMITS.stepTitle, "should state what happens, not ask a question"),
    note: text(LIMITS.stepNote),
    layer: text(LIMITS.stepLayer).optional(),
    from: stepFromSchema.optional(),
    untested: text(LIMITS.stepUntested).optional(),
    slices: z.array(flowSliceSchema, { error: SLICE_COUNT }).min(1, { error: SLICE_COUNT }),
  },
  { error: AN_OBJECT },
);

const STEP_COUNT = "needs at least one step";

export const walkthroughFlowSchema = z.strictObject(
  {
    id: text(),
    title: text(LIMITS.flowTitle),
    summary: text(LIMITS.flowSummary),
    steps: z.array(walkthroughStepSchema, { error: STEP_COUNT }).min(1, { error: STEP_COUNT }),
  },
  { error: AN_OBJECT },
);

export const supportingGroupSchema = z.strictObject(
  {
    id: text(),
    title: text(LIMITS.supportingTitle),
    note: text(LIMITS.supportingNote),
    slices: z.array(supportingSliceSchema, { error: SLICE_COUNT }).min(1, { error: SLICE_COUNT }),
  },
  { error: AN_OBJECT },
);

const FLOW_COUNT =
  "needs at least one flow; if nothing in the PR can be followed in order, leave walkthrough out";

export const walkthroughSchema = z.strictObject(
  {
    ordering: oneOf(WALKTHROUGH_ORDERINGS),
    orderingNote: text(LIMITS.orderingNote),
    flows: z.array(walkthroughFlowSchema, { error: FLOW_COUNT }).min(1, { error: FLOW_COUNT }),
    supporting: z.array(supportingGroupSchema, { error: "must be a list (it may be empty)" }),
  },
  { error: "must be an object; leave the field out when the PR does not need one" },
);

// ---------------------------------------------------------------------------
// the file

export const triageSchema = z.strictObject(
  {
    schemaVersion: z.literal(SCHEMA_VERSION, { error: `must be ${SCHEMA_VERSION}` }),
    pr: triagePrSchema,
    risk: riskSchema,
    files: z.array(triageFileSchema, { error: "must be a list" }),
    decisions: z.array(decisionSchema, { error: "must be a list (it may be empty)" }),
    walkthrough: walkthroughSchema.optional(),
  },
  { error: AN_OBJECT },
);

export type Triage = z.infer<typeof triageSchema>;
export type TriagePr = z.infer<typeof triagePrSchema>;
export type Risk = z.infer<typeof riskSchema>;
export type RiskReason = z.infer<typeof riskReasonSchema>;
export type TriageFile = z.infer<typeof triageFileSchema>;
export type FileFocus = z.infer<typeof fileFocusSchema>;
export type Decision = z.infer<typeof decisionSchema>;
export type DecisionAnchor = z.infer<typeof decisionAnchorSchema>;
export type Walkthrough = z.infer<typeof walkthroughSchema>;
export type WalkthroughFlow = z.infer<typeof walkthroughFlowSchema>;
export type WalkthroughStep = z.infer<typeof walkthroughStepSchema>;
export type StepFrom = z.infer<typeof stepFromSchema>;
export type FlowSlice = z.infer<typeof flowSliceSchema>;
export type SupportingGroup = z.infer<typeof supportingGroupSchema>;
export type SupportingSlice = z.infer<typeof supportingSliceSchema>;

export type RiskTier = (typeof RISK_TIERS)[number];
export type RiskDirection = (typeof RISK_DIRECTIONS)[number];
export type Attention = (typeof ATTENTION_LEVELS)[number];
export type FileCategory = (typeof FILE_CATEGORIES)[number];
export type DecisionKind = (typeof DECISION_KINDS)[number];
export type DecisionImpact = (typeof DECISION_IMPACTS)[number];
export type DecisionSource = (typeof DECISION_SOURCES)[number];
export type DecisionAskOf = (typeof DECISION_ASK_OF)[number];
export type DiffSide = (typeof DIFF_SIDES)[number];
export type WalkthroughOrdering = (typeof WALKTHROUGH_ORDERINGS)[number];

/** A line range on one side of one file, as used by anchors, focus ranges and slices. */
export interface LineRange {
  side: DiffSide;
  startLine: number;
  endLine: number;
}
