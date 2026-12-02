// Enums, length limits and display labels of sift-triage.json version 1.
// Source of truth: skills/sift-pr-triage/references/schema.md.

export const SCHEMA_VERSION = 1;

export const RISK_TIERS = ["low", "medium", "high"] as const;
export const RISK_DIRECTIONS = ["raises", "lowers"] as const;
export const ATTENTION_LEVELS = ["must-read", "worth-a-look", "skim-or-skip"] as const;
export const FILE_CATEGORIES = [
  "logic",
  "data",
  "ui",
  "config",
  "test",
  "resource",
  "i18n",
  "docs",
  "generated",
  "mechanical",
] as const;
export const DECISION_KINDS = [
  "product",
  "behavior",
  "data",
  "scope",
  "tradeoff",
  "security",
  "architecture",
] as const;
/** Ordered from most to least consequential; `decisions` must follow this order. */
export const DECISION_IMPACTS = ["high", "medium", "low"] as const;
export const DECISION_SOURCES = ["description", "code"] as const;
export const DECISION_ASK_OF = ["reviewer", "author"] as const;
export const DIFF_SIDES = ["LEFT", "RIGHT"] as const;
export const WALKTHROUGH_ORDERINGS = [
  "entry-point-first",
  "definition-first",
  "fix-first",
  "data-first",
  "other",
] as const;

/** Maximum lengths, counted in Unicode code points, and list sizes. */
export const LIMITS = {
  riskHeadline: 110,
  riskReasonsMin: 2,
  riskReasonsMax: 5,
  fileReason: 240,
  focusNote: 120,
  decisionTitle: 160,
  decisionDetail: 400,
  orderingNote: 140,
  flowTitle: 60,
  flowSummary: 200,
  stepTitle: 110,
  stepNote: 240,
  stepLayer: 20,
  stepUntested: 200,
  fromText: 80,
  // Not stated in schema.md; the reference validator enforces it.
  fromSymbol: 60,
  sliceNote: 160,
  supportingTitle: 60,
  supportingNote: 240,
} as const;

/** Lower rank means more attention. */
export const ATTENTION_RANK = {
  "must-read": 0,
  "worth-a-look": 1,
  "skim-or-skip": 2,
} as const;

/**
 * The only wording the UI may use for attention levels. The last level is
 * never called "safe": the agent says where attention is best spent, it does
 * not vouch for the code.
 */
export const ATTENTION_LABELS = {
  "must-read": "Must read",
  "worth-a-look": "Worth a look",
  "skim-or-skip": "Skim/skip",
} as const;
