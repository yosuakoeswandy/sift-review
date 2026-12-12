// The tools a triage agent gets from Sift in place of a shell: validate,
// annotate and a few read-only git queries, and the check of every file tool
// call. They run inside the Sift process. None takes a command, and none
// reaches the network: git runs with lazy fetching and every transport off.

import { realpathSync } from "node:fs";
import nodePath from "node:path";
import { formatSummary, annotate } from "@sift/validator";
import { checkOutput, type TriageTarget } from "./check.ts";
import { git, GitError, type GitOptions } from "./git.ts";
import { ToolRefusal, type McpTool } from "./tool.ts";
import { isWithin, pathInside, realPathOf, type PathRules } from "./safe-path.ts";

/** Longest answer of one call, in characters. Claude Code puts longer answers in a file outside the run. */
export const PAGE_CHARS = 40_000;
const LOG_DEFAULT = 30;
const LOG_MAX = 200;

export interface RunToolContext {
  /** The worktree at the head commit. A real path. */
  checkout: string;
  /** The one file the agent writes. */
  output: string;
  /** Sift's own copy of the diff. */
  diffText: string;
  target: TriageTarget;
  headSha: string;
  /** The merge base the diff starts from. */
  baseSha: string;
  /** Path functions; another platform's in tests. */
  rules?: PathRules;
  /**
   * The run's `input` and `skill` folders, as real paths, for the tools of an
   * agent that has no file tools of its own (`function-tools.ts`).
   */
  folders?: { input: string; skill: string };
}

/** The names the agent calls them by, after `mcp__<server>__`. */
export const TOOL_NAMES = ["validate", "annotate", "git"] as const;

export function runTools(context: RunToolContext): McpTool[] {
  return [validateTool(context), annotateTool(context), gitTool(context)];
}

/** Sift's verdict on the triage in the output file, as the agent reads it. */
export function verdictText(context: RunToolContext): { ok: boolean; text: string } {
  const verdict = checkOutput(context.output, context.diffText, context.target, context.headSha);
  if (verdict.ok) return { ok: true, text: formatSummary(verdict.summary) };
  return {
    ok: false,
    text: [
      `${verdict.problems.length} problem(s):`,
      ...verdict.problems.map((p) => ` - ${p}`),
    ].join("\n"),
  };
}

export function validateTool(
  context: RunToolContext,
  description = "Validate the triage file you wrote against the pull request's diff, with the validator Sift will judge it by. Takes no arguments. Answers OK with a summary, or lists every problem. Use it in place of the skill's validate_triage.py.",
): McpTool {
  return {
    name: "validate",
    description,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    call(args) {
      known(args, []);
      return verdictText(context).text;
    },
  };
}

export function annotateTool(context: RunToolContext): McpTool {
  return {
    name: "annotate",
    description:
      "The pull request's diff with the old (L) and new (R) line number of every line: the numbers the validator checks. Give `path` for the files whose path contains it. Long answers come in pages. Use it in place of the skill's annotate_diff.py.",
    inputSchema: {
      type: "object",
      properties: {
        path: {
          type: "string",
          description: "Only files whose path contains this, relative to the checkout",
        },
        page: { type: "integer", minimum: 1, description: "Page of a long answer, from 1" },
      },
      additionalProperties: false,
    },
    call(args) {
      known(args, ["path", "page"]);
      const want =
        args.path === undefined
          ? undefined
          : pathInside(context.checkout, args.path, "path", context.rules);
      const text = annotate(context.diffText, want === "." ? undefined : want);
      if (text.trim() === "") return `No file in the diff has a path containing "${want}".`;
      return paged(text, args.page);
    },
  };
}

type GitQuery = "log" | "show" | "blame" | "file";

export function gitTool(context: RunToolContext): McpTool {
  return {
    name: "git",
    description: [
      "Read-only git queries in the checkout, with fixed arguments. `query` is one of:",
      "- log: commits that lead to the head, newest first; with `path`, those that change it. `maxCount` up to 200 (30 by default).",
      "- show: one commit's message and changes; with `path`, only that file's.",
      "- blame: who last changed each line of `path` at the head; `startLine` and `endLine` narrow it.",
      "- file: the content of `path` at `commit`.",
      '`commit` is "head", "base" (the merge base the diff starts from) or a commit id. Long answers come in pages.',
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", enum: ["log", "show", "blame", "file"] },
        path: { type: "string", description: "A file in the checkout, relative to it" },
        commit: { type: "string", description: '"head", "base" or a commit id' },
        maxCount: { type: "integer", minimum: 1, maximum: LOG_MAX },
        startLine: { type: "integer", minimum: 1 },
        endLine: { type: "integer", minimum: 1 },
        page: { type: "integer", minimum: 1 },
      },
      required: ["query"],
      additionalProperties: false,
    },
    async call(args, signal) {
      known(args, ["query", "path", "commit", "maxCount", "startLine", "endLine", "page"]);
      const query = args.query as GitQuery;
      const path = () => pathInside(context.checkout, args.path, "path", context.rules);
      const optionalPath = () => (args.path === undefined ? undefined : path());
      const commit = () => commitOf(args.commit, context);
      let gitArgs: string[];
      switch (query) {
        case "log": {
          const count = whole(args.maxCount, "maxCount", 1, LOG_MAX) ?? LOG_DEFAULT;
          const file = optionalPath();
          gitArgs = [
            "log",
            `--max-count=${count}`,
            "--format=commit %H%nAuthor: %an%nDate:   %ad%n%n%w(0,4,4)%B",
            "--date=iso",
            ...(file ? ["--follow"] : []),
            "--end-of-options",
            context.headSha,
            "--",
            ...(file ? [file] : []),
          ];
          break;
        }
        case "show": {
          const file = optionalPath();
          gitArgs = [
            "show",
            "--stat",
            "--patch",
            "--find-renames",
            "--end-of-options",
            commit(),
            "--",
            ...(file ? [file] : []),
          ];
          break;
        }
        case "blame": {
          const file = path();
          const start = whole(args.startLine, "startLine", 1);
          const end = whole(args.endLine, "endLine", 1);
          if (start !== undefined && end !== undefined && end < start) {
            throw new ToolRefusal("endLine must not be before startLine.");
          }
          const range =
            start === undefined && end === undefined ? [] : [`-L${start ?? 1},${end ?? ""}`];
          // blame reads --end-of-options as a revision; the head is a commit id anyway.
          gitArgs = ["blame", ...range, context.headSha, "--", file];
          break;
        }
        case "file": {
          const file = path();
          if (file === ".") throw new ToolRefusal("path must name a file.");
          gitArgs = ["show", "--end-of-options", `${commit()}:${file}`];
          break;
        }
        default:
          throw new ToolRefusal('query must be "log", "show", "blame" or "file".');
      }
      const text = await gitAnswer(query, context.checkout, gitArgs, signal);
      return paged(text === "" ? "(no output)\n" : text, args.page);
    },
  };
}

/** What a query of the agent's printed; git's own last words as a refusal when it failed. */
export async function gitAnswer(
  query: string,
  cwd: string,
  args: string[],
  signal: AbortSignal,
  limits: Pick<GitOptions, "timeoutMs" | "maxOutput"> = {},
): Promise<string> {
  try {
    return await readOnlyGit(cwd, args, signal, limits);
  } catch (error) {
    if (error instanceof GitError && error.kind !== "timeout" && error.kind !== "too-much") {
      const said = error.stderr.trim().split("\n").slice(-3).join("\n");
      throw new ToolRefusal(`git ${query} failed${said ? `: ${said}` : "."}`);
    }
    throw error;
  }
}

/** Git with the agent's queries: nothing fetched, nothing written, no pager, no program of the repository's. */
export function readOnlyGit(
  cwd: string,
  args: string[],
  signal: AbortSignal,
  limits: Pick<GitOptions, "timeoutMs" | "maxOutput"> = {},
): Promise<string> {
  return git(
    [
      "--no-pager",
      "--literal-pathspecs",
      "-c",
      "protocol.allow=never",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "diff.external=",
      "-c",
      "color.ui=false",
      ...args.slice(0, 1),
      ...(args[0] === "show" || args[0] === "log" ? ["--no-ext-diff", "--no-textconv"] : []),
      ...args.slice(1),
    ],
    {
      cwd,
      token: null,
      signal,
      env: { GIT_NO_LAZY_FETCH: "1", GIT_OPTIONAL_LOCKS: "0", GIT_NO_REPLACE_OBJECTS: "1" },
      ...limits,
    },
  );
}

function commitOf(value: unknown, context: RunToolContext): string {
  if (value === undefined || value === "head") return context.headSha;
  if (value === "base") return context.baseSha;
  if (typeof value === "string" && /^[0-9a-f]{4,64}$/i.test(value)) return value;
  throw new ToolRefusal('commit must be "head", "base" or a commit id (hexadecimal).');
}

export function whole(
  value: unknown,
  label: string,
  min: number,
  max?: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < min ||
    (max !== undefined && value > max)
  ) {
    throw new ToolRefusal(
      `${label} must be a whole number from ${min}${max === undefined ? "" : ` to ${max}`}.`,
    );
  }
  return value;
}

export function known(args: Record<string, unknown>, names: string[]): void {
  const extra = Object.keys(args).filter((name) => !names.includes(name));
  if (extra.length > 0) throw new ToolRefusal(`Unknown argument(s): ${extra.join(", ")}.`);
}

/** One page of a long text, cut at line ends, with a line that says how to get the next. */
export function paged(text: string, page: unknown, size: number = PAGE_CHARS): string {
  const pages: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const cut = rest.lastIndexOf("\n", size - 1);
    const at = cut > 0 ? cut + 1 : size;
    pages.push(rest.slice(0, at));
    rest = rest.slice(at);
  }
  pages.push(rest);
  const number = whole(page, "page", 1) ?? 1;
  if (number > pages.length) {
    throw new ToolRefusal(
      `There ${pages.length === 1 ? "is 1 page" : `are ${pages.length} pages`}.`,
    );
  }
  if (pages.length === 1) return text;
  const more =
    number < pages.length
      ? ` Call again with page: ${number + 1} for the next.`
      : " The last page.";
  return `${pages[number - 1]}\n[Page ${number} of ${pages.length}.${more}]\n`;
}

export interface FileToolFolders {
  /** The working directory: relative paths are read from here. */
  checkout: string;
  /** Folders the file tools may read, the checkout among them. */
  read: string[];
  /** The one file Write and Edit may change. */
  write: string;
  rules?: PathRules;
}

export type FileToolVerdict = { allow: true } | { allow: false; reason: string };

/**
 * Whether a call of Read, Grep, Glob, Write or Edit may run: every path it
 * names, once its symbolic links are resolved, must be in a folder of the run.
 * Called by the agent tool before each such call.
 */
export function checkFileTool(
  folders: FileToolFolders,
  tool: unknown,
  input: unknown,
): FileToolVerdict {
  const path = folders.rules?.path ?? nodePath;
  const realpath = folders.rules?.realpath ?? realpathSync;
  const args = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const readRoots = folders.read.map((dir) => realpath(dir));
  const deny = (reason: string): FileToolVerdict => ({ allow: false, reason: `Sift: ${reason}` });
  const real = (value: unknown, label: string) =>
    realPathOf(folders.checkout, value, label, folders.rules).real;
  const readable = (value: unknown, label: string): FileToolVerdict => {
    const target = real(value, label);
    return readRoots.some((root) => isWithin(root, target, path))
      ? { allow: true }
      : deny(`${label} ${String(value)} is outside the folders of this run.`);
  };
  try {
    switch (tool) {
      case "Read":
        return readable(args.file_path, "file_path");
      case "Grep":
        return readable(args.path ?? folders.checkout, "path");
      case "Glob": {
        const pattern = args.pattern;
        if (typeof pattern !== "string") return deny("pattern must be text.");
        if (
          path.isAbsolute(pattern) ||
          /^[A-Za-z]:/.test(pattern) ||
          pattern.startsWith("~") ||
          pattern.split(/[\\/]/).includes("..")
        ) {
          return deny(`pattern ${pattern} must stay inside the folder searched.`);
        }
        return readable(args.path ?? folders.checkout, "path");
      }
      case "Write":
      case "Edit": {
        // The output file where it should be: a link put in its place leads elsewhere.
        const target = real(args.file_path, "file_path");
        const expected = path.join(
          realpath(path.dirname(folders.write)),
          path.basename(folders.write),
        );
        return target === expected
          ? { allow: true }
          : deny(`only ${folders.write} may be written.`);
      }
      default:
        return deny(`${String(tool)} is not a file tool Sift allows.`);
    }
  } catch (error) {
    return deny(error instanceof Error ? error.message : String(error));
  }
}
