// Where a path the agent names really leads. Every path argument of Sift's
// agent tools, and every path a file tool call names, goes through here before
// anything reads it.

import { existsSync, realpathSync } from "node:fs";
import nodePath, { type PlatformPath } from "node:path";
import { ToolRefusal } from "./mcp-server.ts";

export interface PathRules {
  /** The path functions of the platform; another platform's in tests. */
  path?: PlatformPath;
  /** The real path of a path that exists; `fs.realpathSync` by default. */
  realpath?: (path: string) => string;
  /** Whether a path exists; `fs.existsSync` by default. */
  exists?: (path: string) => boolean;
}

/**
 * A path as the agent wrote it, made absolute against `base` and with every
 * symbolic link on the way resolved. Refuses what can only be a mistake or a
 * trick: an empty path, a NUL byte, an option (`-…`), git pathspec magic
 * (`:…`), and on macOS and Linux a backslash or a drive letter, which are
 * Windows paths there.
 */
export function realPathOf(base: string, input: unknown, label: string, rules: PathRules = {}) {
  const path = rules.path ?? nodePath;
  if (typeof input !== "string" || input.trim() === "") {
    throw new ToolRefusal(`${label} must be a path.`);
  }
  if (input.includes("\0")) throw new ToolRefusal(`${label} contains a NUL byte.`);
  if (input.startsWith("-")) {
    throw new ToolRefusal(`${label} "${input}" starts with "-"; Sift takes no options here.`);
  }
  if (input.startsWith(":")) {
    throw new ToolRefusal(`${label} "${input}" starts with ":"; write a plain path.`);
  }
  if (path.sep === "/" && (input.includes("\\") || /^[A-Za-z]:/.test(input))) {
    throw new ToolRefusal(`${label} "${input}" is a Windows path; write paths with "/".`);
  }
  const absolute = path.resolve(base, input);
  return { absolute, real: realThrough(absolute, rules) };
}

/** The real path of `absolute`: of its longest part that exists, with the rest added back. */
function realThrough(absolute: string, rules: PathRules): string {
  const path = rules.path ?? nodePath;
  const exists = rules.exists ?? existsSync;
  const realpath = rules.realpath ?? realpathSync;
  const rest: string[] = [];
  let current = absolute;
  for (;;) {
    if (exists(current)) {
      return rest.length ? path.join(realpath(current), ...rest.reverse()) : realpath(current);
    }
    const parent = path.dirname(current);
    if (parent === current) return absolute;
    rest.push(path.basename(current));
    current = parent;
  }
}

/** Whether `target` is `root` or inside it. Both absolute and real. */
export function isWithin(root: string, target: string, path: PlatformPath = nodePath): boolean {
  const relative = path.relative(root, target);
  if (relative === "") return true;
  return relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

/**
 * A path inside `root` (a real path), relative to it and written with "/".
 * Relative paths are read from `root`. Refused when it leaves `root`, by
 * "..", as an absolute path, or through a symbolic link.
 */
export function pathInside(
  root: string,
  input: unknown,
  label: string,
  rules: PathRules = {},
): string {
  const path = rules.path ?? nodePath;
  const { absolute, real } = realPathOf(root, input, label, rules);
  if (!isWithin(root, absolute, path)) {
    throw new ToolRefusal(`${label} "${String(input)}" is outside the checkout.`);
  }
  if (!isWithin(root, real, path)) {
    throw new ToolRefusal(
      `${label} "${String(input)}" leads outside the checkout through a symbolic link.`,
    );
  }
  const relative = path.relative(root, absolute);
  return relative === "" ? "." : relative.split(path.sep).join("/");
}
