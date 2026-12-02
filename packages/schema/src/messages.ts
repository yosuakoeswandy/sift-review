// Problem messages in the wording of the reference validator
// (skills/sift-pr-triage/scripts/validate_triage.py), so that the agent sees
// the same text whichever validator checked its output.

import type { z } from "zod";

/** A value as Python's repr() prints it: 'text', None, True, 12. */
export function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (typeof value === "string") {
    const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
    let out = "";
    for (const ch of value) {
      const code = ch.codePointAt(0) ?? 0;
      if (ch === "\\") out += "\\\\";
      else if (ch === quote) out += "\\" + quote;
      else if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else if (code < 0x20 || code === 0x7f) out += "\\x" + code.toString(16).padStart(2, "0");
      else out += ch;
    }
    return quote + out + quote;
  }
  if (Array.isArray(value)) return "[" + value.map(pyRepr).join(", ") + "]";
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    return "{" + entries.map(([k, v]) => `${pyRepr(k)}: ${pyRepr(v)}`).join(", ") + "}";
  }
  return String(value);
}

/** A value as a Python f-string prints it: strings bare, everything else as repr. */
export function pyStr(value: unknown): string {
  return typeof value === "string" ? value : pyRepr(value);
}

/** "must be one of ['a', 'b']", with the values sorted as the reference validator prints them. */
export function mustBeOneOf(values: readonly string[]): string {
  return `must be one of ${pyRepr([...values].sort())}`;
}

/** ["files", 0, "focus", 1] -> "files[0].focus[1]"; the root is "top level". */
export function formatPath(path: readonly PropertyKey[]): string {
  if (path.length === 0) return "top level";
  let out = "";
  for (const seg of path) {
    if (typeof seg === "number") out += `[${seg}]`;
    else out += (out ? "." : "") + String(seg);
  }
  return out;
}

/**
 * Turn one Zod issue into problem messages.
 *
 * The schema writes each message as the text that follows the field's path,
 * for example "must be a non-empty string". A message that starts with ":"
 * is about the object that holds the field, not the field, and is attached to
 * the parent path.
 */
export function formatIssue(issue: z.core.$ZodIssue): string[] {
  if (issue.code === "unrecognized_keys") {
    return issue.keys.map((key) => `${formatPath(issue.path)}: unknown field ${pyRepr(key)}`);
  }
  if (issue.path.length === 0) {
    return ["sift-triage.json must hold one JSON object"];
  }
  if (issue.message.startsWith(":")) {
    return [formatPath(issue.path.slice(0, -1)) + issue.message];
  }
  return [`${formatPath(issue.path)} ${issue.message}`];
}

/** All problems of a failed parse, in schema order, without duplicates. */
export function formatIssues(issues: readonly z.core.$ZodIssue[]): string[] {
  return [...new Set(issues.flatMap(formatIssue))];
}
