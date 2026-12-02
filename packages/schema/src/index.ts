import type { z } from "zod";
import { formatIssues } from "./messages.ts";
import { triageSchema, type Triage } from "./triage.ts";

export * from "./constants.ts";
export * from "./triage.ts";
export { formatIssue, formatIssues, formatPath, mustBeOneOf, pyRepr, pyStr } from "./messages.ts";

export type ParseTriageResult =
  { ok: true; triage: Triage } | { ok: false; problems: string[]; issues: z.core.$ZodIssue[] };

/**
 * Check a parsed JSON value against the version 1 schema.
 *
 * This checks the shape only. A triage is accepted by Sift when
 * `validateTriage` from @sift/validator passes, which also checks it against
 * its diff.
 */
export function parseTriage(input: unknown): ParseTriageResult {
  const result = triageSchema.safeParse(input);
  if (result.success) return { ok: true, triage: result.data };
  return { ok: false, problems: formatIssues(result.error.issues), issues: result.error.issues };
}
