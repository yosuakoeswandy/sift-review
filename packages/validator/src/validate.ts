// Validate a sift-triage.json value against the diff it describes.
//
// A port of skills/sift-pr-triage/scripts/validate_triage.py. Checks of a
// single field (types, enums, lengths, unknown fields) come from the Zod
// schema in @sift/schema. Everything that relates two parts of the file, or
// the file to its diff, is ported here and follows the Python script check by
// check, with the same messages. Like the script, these checks run on the raw
// JSON value and keep going after a problem, so one run reports everything.
//
// test/agreement.test.ts runs both validators over the same cases and fails
// when they report different problems.

import {
  hasLines,
  linesInRange,
  parseDiff,
  resolveRange,
  type DiffFile,
  type DiffSide,
  type ParsedDiff,
} from "@sift/diff";
import {
  ATTENTION_LEVELS,
  ATTENTION_RANK,
  DECISION_IMPACTS,
  formatIssue,
  formatIssues,
  pyRepr,
  pyStr,
  triageSchema,
  type Attention,
  type RiskTier,
  type Triage,
} from "@sift/schema";

export interface ValidationSummary {
  tier: RiskTier;
  /** Number of files at each attention level. */
  files: Record<Attention, number>;
  decisions: number;
  /** Null when the triage has no walkthrough. */
  walkthrough: { flows: number; steps: number; supporting: number } | null;
}

export type ValidationResult =
  | { ok: true; triage: Triage; diff: ParsedDiff; summary: ValidationSummary }
  | { ok: false; problems: string[] };

type Json = Record<string, unknown>;

const RANGE_FIELDS = new Set<PropertyKey>(["side", "startLine", "endLine"]);

/** A range wider than this is not expanded line by line; no real hunk comes close. */
const MAX_RANGE_EXPANSION = 100_000;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isInt(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

function isSide(value: unknown): value is DiffSide {
  return value === "LEFT" || value === "RIGHT";
}

function isAttention(value: unknown): value is Attention {
  return (ATTENTION_LEVELS as readonly unknown[]).includes(value);
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Python's truthiness, for the few places where the script relies on it. */
function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  if (isObject(value)) return Object.keys(value).length > 0;
  return Boolean(value);
}

/** [1, 2, 3, 7] -> "1-3, 7" */
export function compress(numbers: readonly number[]): string {
  const sorted = [...numbers].sort((a, b) => a - b);
  const out: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1] === (sorted[j] ?? 0) + 1) j++;
    out.push(i === j ? `${sorted[i]}` : `${sorted[i]}-${sorted[j]}`);
    i = j + 1;
  }
  return out.join(", ");
}

const key = (side: string, line: number) => `${side}:${line}`;

interface SliceInfo {
  where: string;
  step: unknown;
  path: string;
  /** Covered lines as "SIDE:line" keys, in the script's order: LEFT before RIGHT, then by line. */
  covered: string[];
  coveredSet: Set<string>;
  repeat: boolean;
  attention: unknown;
  flow: boolean;
}

class Checker {
  readonly problems: string[] = [];
  private readonly diff: ParsedDiff;
  private readonly files = new Map<string, DiffFile>();

  constructor(diff: ParsedDiff) {
    this.diff = diff;
    for (const file of diff.files) this.files.set(file.path, file);
  }

  err(message: string): void {
    this.problems.push(message);
  }

  file(path: unknown): DiffFile | undefined {
    return typeof path === "string" ? this.files.get(path) : undefined;
  }

  /** The side is valid, the numbers form a range, and every line of it is shown by a hunk. */
  lineRange(range: Json, where: string, path: unknown): void {
    const side = range.side;
    if (!isSide(side)) {
      this.err(`${where}.side must be LEFT or RIGHT`);
      return;
    }
    const a = range.startLine;
    const b = range.endLine;
    if (!isInt(a) || !isInt(b) || a < 1 || b < a) {
      this.err(`${where} needs integer startLine <= endLine (got ${pyRepr(a)}..${pyRepr(b)})`);
      return;
    }
    const file = this.file(path);
    if (!file) return; // reported separately
    const resolved = resolveRange(file, side, a, b);
    if (!resolved.ok) {
      const shown =
        resolved.missing.slice(0, 6).join(", ") + (resolved.missing.length > 6 ? "..." : "");
      this.err(
        `${where}: ${side} line(s) ${shown} of ${pyStr(path)} are not in the diff; anchor only lines shown in a hunk`,
      );
    }
  }

  // -------------------------------------------------------------------------
  // risk, files, decisions

  run(data: Json): ValidationSummary["walkthrough"] {
    const risk = isObject(data.risk) ? data.risk : {};
    asList(risk.reasons).forEach((reason, i) => {
      if (!isObject(reason)) return;
      for (const path of asList(reason.paths)) {
        if (!this.file(path)) {
          this.err(`risk.reasons[${i}].paths: ${pyStr(path)} is not a file in the diff`);
        }
      }
    });

    // Keyed by whatever the entry gives as its path, as in the script.
    const seen = new Map<unknown, Json>();
    asList(data.files).forEach((entry, i) => {
      if (!isObject(entry)) return;
      const where = `files[${i}]`;
      const path = entry.path ?? null;
      if (seen.has(path)) this.err(`${where}: ${pyStr(path)} is listed more than once`);
      seen.set(path, entry);
      if (!this.file(path)) this.err(`${where}: ${pyStr(path)} is not a file in the diff`);
      asList(entry.focus).forEach((focus, j) => {
        if (isObject(focus)) this.lineRange(focus, `${where}.focus[${j}]`, path);
      });
    });
    for (const file of this.diff.files) {
      if (!seen.has(file.path)) this.err(`files: ${file.path} is in the diff but has no entry`);
    }

    const decisions = asList(data.decisions);
    const ids = new Set<unknown>();
    const rank = new Map<unknown, number>(DECISION_IMPACTS.map((impact, i) => [impact, i]));
    let lastRank = 0;
    // "path / side / line" -> id of the decision that anchors it
    const claimed = new Map<string, unknown>();
    decisions.forEach((decision, i) => {
      if (!isObject(decision)) return;
      const where = `decisions[${i}]`;
      const id = decision.id ?? null;
      if (ids.has(id)) this.err(`${where}.id ${pyRepr(id)} is not unique`);
      ids.add(id);

      const impactRank = rank.get(decision.impact);
      if (impactRank !== undefined) {
        if (impactRank < lastRank) {
          this.err(
            `${where}: decisions must be ordered by impact, high first; this '${pyStr(decision.impact)}' one follows a lower one`,
          );
        }
        lastRank = Math.max(lastRank, impactRank);
      }
      const { source, askOf } = decision;
      if (
        (source === "description" && askOf === "author") ||
        (source === "code" && askOf === "reviewer")
      ) {
        this.err(
          `${where}: source 'description' pairs with askOf 'reviewer', and 'code' with 'author'`,
        );
      }

      const spans = new Map<string, { lo: number; hi: number; index: number }[]>();
      asList(decision.anchors).forEach((anchor, j) => {
        if (!isObject(anchor)) return;
        const path = anchor.path ?? null;
        const { startLine: lo, endLine: hi, side } = anchor;
        if (isInt(lo) && isInt(hi) && lo <= hi) {
          const spanKey = JSON.stringify([path, side]);
          const others = spans.get(spanKey) ?? [];
          for (const other of others) {
            if (lo <= other.hi + 5 && other.lo <= hi + 5) {
              this.err(
                `${where}.anchors[${j}] is within 5 lines of anchors[${other.index}] in ${pyStr(path)}; merge them into one range`,
              );
            }
          }
          others.push({ lo, hi, index: j });
          spans.set(spanKey, others);
          const last = Math.min(hi, lo + MAX_RANGE_EXPANSION);
          for (let n = lo; n <= last; n++) {
            const lineKey = JSON.stringify([path, side, n]);
            const other = claimed.get(lineKey) ?? null;
            if (other !== null && other !== id) {
              this.err(
                `${where}.anchors[${j}]: ${pyStr(side)} line ${n} of ${pyStr(path)} is already anchored by decision ${pyRepr(other)}; no two decisions may share a line`,
              );
              break;
            }
            claimed.set(lineKey, id);
          }
        }
        if (!this.file(path)) {
          this.err(`${where}.anchors[${j}]: ${pyStr(path)} is not a file in the diff`);
        }
        this.lineRange(anchor, `${where}.anchors[${j}]`, path);
        if (seen.get(path)?.attention === "skim-or-skip") {
          this.err(
            `${where}.anchors[${j}]: ${pyStr(path)} carries a decision but is marked 'skim-or-skip'; a file with a decision is at least 'worth-a-look'`,
          );
        }
      });
    });

    if (!("walkthrough" in data)) return null;
    return this.walkthrough(data.walkthrough, seen, decisions);
  }

  // -------------------------------------------------------------------------
  // walkthrough

  private walkthrough(
    wt: unknown,
    seen: Map<unknown, Json>,
    decisions: unknown[],
  ): NonNullable<ValidationSummary["walkthrough"]> {
    if (!isObject(wt)) return { flows: 0, steps: 0, supporting: 0 };
    const flows = asList(wt.flows);
    const groups = asList(wt.supporting);

    const ids = new Set<unknown>();
    const slices: SliceInfo[] = [];
    const stepOrder: unknown[] = [];
    const stepText = new Map<unknown, string[]>();

    const newId = (owner: Json, where: string): unknown => {
      const id = owner.id ?? null;
      if (ids.has(id)) this.err(`${where}.id ${pyRepr(id)} is not unique within the walkthrough`);
      ids.add(id);
      return id;
    };

    const doSlices = (owner: Json, where: string, stepId: unknown, inFlow: boolean) => {
      asList(owner.slices).forEach((slice, j) => {
        if (!isObject(slice)) return;
        const w = `${where}.slices[${j}]`;
        const path = slice.path ?? null;
        const file = this.file(path);
        if (!file || typeof path !== "string") {
          this.err(`${w}: ${pyStr(path)} is not a file in the diff`);
          return;
        }
        let covered: string[] = [];
        const texts: string[] = [];
        if (!hasLines(file)) {
          if ("side" in slice || "startLine" in slice || "endLine" in slice) {
            this.err(
              `${w}: ${path} has no lines in the diff (binary or rename only); give the path alone`,
            );
          }
        } else {
          this.lineRange(slice, w, path);
          const { startLine: a, endLine: b, side } = slice;
          if (isInt(a) && isInt(b) && isSide(side) && a <= b) {
            // Every line of the range counts as covered, shown or not, plus the
            // removed lines that travel with a RIGHT range.
            const left = new Set<number>();
            const right = new Set<number>();
            const own = side === "LEFT" ? left : right;
            const last = Math.min(b, a + MAX_RANGE_EXPANSION);
            for (let n = a; n <= last; n++) own.add(n);
            for (const line of linesInRange(file, side, a, b)) {
              texts.push(line.text);
              if (side === "RIGHT" && line.oldLine !== null) left.add(line.oldLine);
            }
            const sort = (set: Set<number>) => [...set].sort((x, y) => x - y);
            covered = [
              ...sort(left).map((n) => key("LEFT", n)),
              ...sort(right).map((n) => key("RIGHT", n)),
            ];
          }
        }
        slices.push({
          where: w,
          step: stepId,
          path,
          covered,
          coveredSet: new Set(covered),
          repeat: truthy(slice.repeat),
          attention: slice.attention,
          flow: inFlow,
        });
        stepText.set(stepId, [...(stepText.get(stepId) ?? []), ...texts]);
      });
    };

    let stepCount = 0;
    flows.forEach((flow, i) => {
      if (!isObject(flow)) return;
      const where = `walkthrough.flows[${i}]`;
      newId(flow, where);
      asList(flow.steps).forEach((step, k) => {
        if (!isObject(step)) return;
        const w = `${where}.steps[${k}]`;
        const stepId = newId(step, w);
        stepCount++;
        doSlices(step, w, stepId, true);
        const from = step.from;
        if (isObject(from)) {
          const source = from.step ?? null;
          const symbol = from.symbol;
          if (!stepOrder.includes(source)) {
            this.err(`${w}.from.step ${pyRepr(source)} must be the id of an earlier step`);
          } else if (typeof symbol === "string" && symbol.trim() !== "") {
            if (!/^[A-Za-z_$][\p{L}\p{N}_$.:-]*$/u.test(symbol)) {
              this.err(
                `${w}.from.symbol ${pyRepr(symbol)} must be a single identifier as written in the code, without spaces or parentheses`,
              );
            } else {
              // "-" and ":" are literal outside a character class and need no escape.
              const escaped = symbol.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
              const whole = new RegExp(`(?<![\\p{L}\\p{N}_$])${escaped}(?![\\p{L}\\p{N}_$])`, "u");
              const places: [string, unknown][] = [
                ["this step", stepId],
                [`step ${pyRepr(source)}`, source],
              ];
              for (const [which, id] of places) {
                if (!(stepText.get(id) ?? []).some((text) => whole.test(text))) {
                  this.err(
                    `${w}.from.symbol ${pyRepr(symbol)} does not appear in the slices of ${which}; ` +
                      "name a symbol both steps contain, point at the step that really leads here, or drop the connector",
                  );
                }
              }
            }
          }
        }
        stepOrder.push(stepId);
      });
    });
    groups.forEach((group, i) => {
      if (!isObject(group)) return;
      const where = `walkthrough.supporting[${i}]`;
      const groupId = newId(group, where);
      doSlices(group, where, groupId, false);
    });

    // Each changed line sits in exactly one non-repeat slice.
    const owner = new Map<string, SliceInfo>(); // "path / SIDE:line" -> slice
    const ownerKey = (path: string, lineKey: string) => `${path}\n${lineKey}`;
    for (const slice of slices) {
      if (slice.repeat) continue;
      let clash: { lineKey: string; other: SliceInfo } | null = null;
      for (const lineKey of slice.covered) {
        const other = owner.get(ownerKey(slice.path, lineKey));
        if (other !== undefined && clash === null) clash = { lineKey, other };
        owner.set(ownerKey(slice.path, lineKey), slice);
      }
      if (clash) {
        const [side, line] = clash.lineKey.split(":");
        this.err(
          `${slice.where} overlaps ${clash.other.where} at ${side} line ${line} of ${slice.path}; ` +
            "a line belongs to one slice, and a second showing of it is a slice with repeat: true",
        );
      }
    }
    for (const file of this.diff.files) {
      const missing: Record<DiffSide, number[]> = { LEFT: [], RIGHT: [] };
      let changed = 0;
      for (const hunk of file.hunks) {
        for (const line of hunk.lines) {
          if (line.kind === "add" && line.newLine !== null) {
            changed++;
            if (!owner.has(ownerKey(file.path, key("RIGHT", line.newLine)))) {
              missing.RIGHT.push(line.newLine);
            }
          } else if (line.kind === "del" && line.oldLine !== null) {
            changed++;
            if (!owner.has(ownerKey(file.path, key("LEFT", line.oldLine)))) {
              missing.LEFT.push(line.oldLine);
            }
          }
        }
      }
      for (const side of ["RIGHT", "LEFT"] as const) {
        if (missing[side].length > 0) {
          this.err(
            `walkthrough: ${side} line(s) ${compress(missing[side])} of ${file.path} are changed but not in any slice; ` +
              "place them in a step or a supporting group",
          );
        }
      }
      if (changed === 0 && !slices.some((slice) => slice.path === file.path)) {
        this.err(
          `walkthrough: ${file.path} has no slice; a file without diff lines still needs one slice naming its path`,
        );
      }
    }

    // A repeat re-shows part of one slice that belongs to a different step.
    for (const slice of slices) {
      if (!slice.repeat || slice.covered.length === 0) continue;
      const homes = new Set<SliceInfo>();
      let loose = false;
      for (const lineKey of slice.covered) {
        const home = owner.get(ownerKey(slice.path, lineKey));
        if (home) homes.add(home);
        else loose = true;
      }
      const [home] = homes;
      if (loose || homes.size !== 1 || home === undefined) {
        this.err(`${slice.where}: a repeat must lie inside a single non-repeat slice`);
      } else if (home.step === slice.step) {
        this.err(
          `${slice.where}: repeats lines already shown in the same step; a repeat belongs to a different step than the slice it comes from`,
        );
      }
    }

    // File attention is the highest attention of the file's slices in flows.
    const best = new Map<string, number>();
    for (const slice of slices) {
      if (slice.flow && !slice.repeat && isAttention(slice.attention)) {
        best.set(slice.path, Math.min(best.get(slice.path) ?? 3, ATTENTION_RANK[slice.attention]));
      }
    }
    for (const [path, entry] of seen) {
      const attention = entry.attention;
      if (!isAttention(attention) || typeof path !== "string" || !this.file(path)) continue;
      if (!slices.some((slice) => slice.path === path)) continue;
      const bestRank = best.get(path);
      const want =
        ATTENTION_LEVELS.find((level) => ATTENTION_RANK[level] === bestRank) ?? "skim-or-skip";
      if (attention !== want) {
        const why =
          bestRank !== undefined
            ? `its slices in flows go up to ${pyRepr(want)}`
            : "all of its slices are in supporting groups";
        this.err(
          `files: ${path} is ${pyRepr(attention)} but ${why}; a file takes the highest attention of its slices`,
        );
      }
    }

    // Every decision anchor is visible inside a step, so its card has somewhere to appear.
    decisions.forEach((decision, i) => {
      if (!isObject(decision)) return;
      asList(decision.anchors).forEach((anchor, j) => {
        if (!isObject(anchor)) return;
        const { path, side, startLine: lo, endLine: hi } = anchor;
        if (typeof path !== "string" || !this.file(path)) return;
        if (!isSide(side) || !isInt(lo) || !isInt(hi) || lo > hi) return;
        const inside = (slice: SliceInfo) => {
          for (let n = lo; n <= hi; n++) if (!slice.coveredSet.has(key(side, n))) return false;
          return true;
        };
        if (!slices.some((slice) => slice.flow && slice.path === path && inside(slice))) {
          this.err(
            `decisions[${i}].anchors[${j}]: ${side} lines ${lo}-${hi} of ${path} are not inside a single slice of a step; ` +
              "widen a slice or add a repeat slice in the step this decision belongs to",
          );
        }
      });
    });

    return { flows: flows.length, steps: stepCount, supporting: groups.length };
  }
}

/**
 * Validate a parsed sift-triage.json value against its diff.
 *
 * @param input the parsed JSON, of any shape
 * @param diff  the unified diff text the triage was written for, or that text already parsed
 * @returns the typed triage and the parsed diff when nothing is wrong; otherwise every problem found
 */
export function validateTriage(input: unknown, diff: string | ParsedDiff): ValidationResult {
  const parsedDiff = typeof diff === "string" ? parseDiff(diff) : diff;
  const parsed = triageSchema.safeParse(input);
  const problems: string[] = [];
  let walkthrough: ValidationSummary["walkthrough"] = null;

  if (!parsed.success) {
    // Range fields are reported by lineRange below, in the script's words.
    const issues = parsed.error.issues.filter(
      (issue) => !RANGE_FIELDS.has(issue.path.at(-1) ?? ""),
    );
    problems.push(...issues.flatMap(formatIssue));
  }
  if (isObject(input)) {
    const checker = new Checker(parsedDiff);
    walkthrough = checker.run(input);
    problems.push(...checker.problems);
  }
  if (problems.length === 0 && !parsed.success) {
    // Cannot happen while the two layers agree; never accept what the schema rejects.
    problems.push(...formatIssues(parsed.error.issues));
  }
  if (problems.length > 0 || !parsed.success) {
    return { ok: false, problems: [...new Set(problems)] };
  }

  const triage = parsed.data;
  const files: Record<Attention, number> = { "must-read": 0, "worth-a-look": 0, "skim-or-skip": 0 };
  for (const file of triage.files) files[file.attention]++;
  return {
    ok: true,
    triage,
    diff: parsedDiff,
    summary: {
      tier: triage.risk.tier,
      files,
      decisions: triage.decisions.length,
      walkthrough: triage.walkthrough ? walkthrough : null,
    },
  };
}

/** The one-line result the reference validator prints for a valid triage. */
export function formatSummary(summary: ValidationSummary): string {
  const { files, walkthrough } = summary;
  const walk = walkthrough
    ? `walkthrough ${walkthrough.steps} step(s) in ${walkthrough.flows} flow(s), ${walkthrough.supporting} supporting group(s)`
    : "no walkthrough";
  return (
    `OK: tier ${summary.tier}; files must-read=${files["must-read"]} worth-a-look=${files["worth-a-look"]} ` +
    `skim-or-skip=${files["skim-or-skip"]}; ${summary.decisions} decision(s); ${walk}`
  );
}
