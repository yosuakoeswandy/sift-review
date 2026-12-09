// The tools of a triage agent that has none of its own: a model called over
// its API from inside Sift, which can do nothing but call these functions.
// Besides validate, annotate and git (agent-tools.ts) they list, search and
// read the repository at the head commit, read the run's inputs, and take the
// finished triage.
//
// None takes a command, a URL or an absolute path. The repository is read from
// git's objects at the head commit, never by opening a file of the checkout:
// a symbolic link in the pull request is a name in a listing and a line of
// text, and nothing follows it. Every path argument still goes through
// safe-path.ts first. A search runs in a git process with a limit of time and
// of output, so no pattern can hold up the run or Sift.

import { lstatSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import nodePath from "node:path";
import {
  annotateTool,
  gitAnswer,
  gitTool,
  known,
  paged,
  validateTool,
  verdictText,
  whole,
  type RunToolContext,
} from "./agent-tools.ts";
import { GitError } from "./git.ts";
import { pathInside } from "./safe-path.ts";
import { ToolRefusal, type McpTool } from "./tool.ts";

/** A search is stopped after this long. */
export const SEARCH_TIMEOUT_MS = 10_000;
/** The most a search may print before it is stopped, in bytes. */
const SEARCH_MAX_OUTPUT = 4 * 1024 * 1024;
const SEARCH_DEFAULT = 100;
const SEARCH_MAX = 500;
/** A matching line longer than this is cut: minified files have lines of megabytes. */
const LINE_CHARS = 400;
const PATTERN_CHARS = 1000;
const GLOB_CHARS = 200;
/** The most changes one `revise` call makes. */
const REVISE_MAX = 200;

/** The tools, in the order the model is told about them. The order is part of what the API caches. */
export function functionTools(context: RunToolContext): McpTool[] {
  if (!context.folders)
    throw new Error("The function tools need the run's input and skill folders.");
  return [
    inputTool(context, context.folders),
    annotateTool(context),
    listTool(context),
    searchTool(context),
    readTool(context),
    gitTool(context),
    submitTool(context),
    reviseTool(context),
    validateTool(
      context,
      "Validate the triage you last submitted or revised against the pull request's diff, with the validator Sift judges it by. Takes no arguments. `submit` and `revise` already answer with the same verdict.",
    ),
  ];
}

// ---------------------------------------------------------------------------
// The repository at the head commit.

function listTool(context: RunToolContext): McpTool {
  return {
    name: "list",
    description: [
      "List files of the repository at the pull request's head commit.",
      "Without `pattern`: the entries of the folder `path` (the root by default), folders with a trailing /.",
      "With `pattern`: every file under `path` whose path matches it. `*` matches within a name, `**` across folders, `?` one character; a pattern without / is matched against the file name alone, so `*.ts` finds every TypeScript file.",
      "Long answers come in pages.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "A folder of the repository, relative to its root" },
        pattern: { type: "string", description: "A glob, such as *.ts or src/**/test_*.py" },
        page: { type: "integer", minimum: 1 },
      },
      additionalProperties: false,
    },
    async call(args, signal) {
      known(args, ["path", "pattern", "page"]);
      const folder =
        args.path === undefined
          ? "."
          : pathInside(context.checkout, args.path, "path", context.rules);
      const pattern = args.pattern === undefined ? null : globOf(args.pattern);
      const listed = await gitAnswer(
        "ls-tree",
        context.checkout,
        [
          "ls-tree",
          "-z",
          ...(pattern ? ["-r"] : []),
          "--end-of-options",
          // A folder is listed by naming it with a trailing slash; a file by its name.
          context.headSha,
          ...(folder === "." ? [] : ["--", pattern ? folder : `${folder}/`]),
        ],
        signal,
      );
      const prefix = folder === "." ? "" : `${folder}/`;
      const lines: string[] = [];
      for (const entry of listed.split("\0")) {
        // "<mode> <type> <id>\t<path>"
        const tab = entry.indexOf("\t");
        if (tab < 0) continue;
        const [mode, type] = entry.slice(0, tab).split(" ");
        const path = entry.slice(tab + 1);
        if (pattern && !pattern(path.startsWith(prefix) ? path.slice(prefix.length) : path)) {
          continue;
        }
        lines.push(
          type === "tree"
            ? `${path}/`
            : type === "commit"
              ? `${path} (a submodule; its files are not in this repository)`
              : mode === "120000"
                ? `${path} (a symbolic link)`
                : path,
        );
      }
      if (lines.length === 0) {
        return pattern
          ? `No file under ${folder === "." ? "the root" : folder} matches the pattern.`
          : `${folder} is not a folder of the repository at the head commit, or it is empty.`;
      }
      return paged(lines.join("\n") + "\n", args.page);
    },
  };
}

function readTool(context: RunToolContext): McpTool {
  return {
    name: "read",
    description:
      'Read a file of the repository at the pull request\'s head commit, with its line numbers. `startLine` and `endLine` narrow it to a part, which is the way to read a large file. Long answers come in pages. For the file before the pull request, use `git` with `query: "file"` and `commit: "base"`.',
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "A file of the repository, relative to its root" },
        startLine: { type: "integer", minimum: 1 },
        endLine: { type: "integer", minimum: 1 },
        page: { type: "integer", minimum: 1 },
      },
      required: ["path"],
      additionalProperties: false,
    },
    async call(args, signal) {
      known(args, ["path", "startLine", "endLine", "page"]);
      const file = pathInside(context.checkout, args.path, "path", context.rules);
      if (file === ".") throw new ToolRefusal("path must name a file.");
      const start = whole(args.startLine, "startLine", 1) ?? 1;
      const end = whole(args.endLine, "endLine", 1);
      if (end !== undefined && end < start) {
        throw new ToolRefusal("endLine must not be before startLine.");
      }
      const text = await gitAnswer(
        "file",
        context.checkout,
        ["show", "--end-of-options", `${context.headSha}:${file}`],
        signal,
      );
      if (text.slice(0, 8000).includes("\0")) {
        return `${file} is a binary file of ${Buffer.byteLength(text)} bytes.\n`;
      }
      const lines = text.split("\n");
      // A file that ends with a line break has no line after it.
      if (lines.at(-1) === "") lines.pop();
      if (lines.length === 0) return `${file} is empty.\n`;
      if (start > lines.length) {
        throw new ToolRefusal(`${file} has ${lines.length} line(s).`);
      }
      const last = Math.min(end ?? lines.length, lines.length);
      const width = String(last).length;
      const numbered = lines
        .slice(start - 1, last)
        .map((line, index) => `${String(start + index).padStart(width)}\t${line}`);
      const whole_ = start === 1 && last === lines.length;
      const head = whole_
        ? `${file}: ${lines.length} line(s)`
        : `${file}: lines ${start} to ${last} of ${lines.length}`;
      return paged(`${head}\n${numbered.join("\n")}\n`, args.page);
    },
  };
}

/** `timeoutMs` is the search's limit of time; a test passes a short one. */
export function searchTool(context: RunToolContext, timeoutMs = SEARCH_TIMEOUT_MS): McpTool {
  return {
    name: "search",
    description: [
      "Search the text files of the repository at the pull request's head commit, as `git grep` does. Answers with path:line:text for each matching line.",
      "`pattern` is an extended regular expression, or plain text with `fixed: true`. `path` narrows the search to one folder or file. `maxResults` is 100 by default and at most 500.",
      "A search that takes more than ten seconds is stopped: narrow `path` or simplify the pattern.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        pattern: { type: "string" },
        path: { type: "string", description: "A folder or file of the repository" },
        fixed: { type: "boolean", description: "Read the pattern as plain text" },
        ignoreCase: { type: "boolean" },
        maxResults: { type: "integer", minimum: 1, maximum: SEARCH_MAX },
      },
      required: ["pattern"],
      additionalProperties: false,
    },
    async call(args, signal) {
      known(args, ["pattern", "path", "fixed", "ignoreCase", "maxResults"]);
      const pattern = args.pattern;
      if (typeof pattern !== "string" || pattern === "") {
        throw new ToolRefusal("pattern must be text.");
      }
      if (pattern.length > PATTERN_CHARS || /[\0\n\r]/.test(pattern)) {
        throw new ToolRefusal(`pattern must be one line of at most ${PATTERN_CHARS} characters.`);
      }
      const fixed = flag(args.fixed, "fixed");
      const ignoreCase = flag(args.ignoreCase, "ignoreCase");
      const max = whole(args.maxResults, "maxResults", 1, SEARCH_MAX) ?? SEARCH_DEFAULT;
      const within =
        args.path === undefined
          ? "."
          : pathInside(context.checkout, args.path, "path", context.rules);
      let found: string;
      try {
        found = await gitAnswer(
          "grep",
          context.checkout,
          [
            "grep",
            "--no-color",
            "--line-number",
            // Binary files are left out.
            "-I",
            fixed ? "--fixed-strings" : "--extended-regexp",
            ...(ignoreCase ? ["--ignore-case"] : []),
            // The pattern follows -e, so one that starts with - is still a pattern.
            "-e",
            pattern,
            context.headSha,
            ...(within === "." ? [] : ["--", within]),
          ],
          signal,
          { timeoutMs, maxOutput: SEARCH_MAX_OUTPUT },
        );
      } catch (error) {
        if (error instanceof GitError && error.kind === "timeout") {
          throw new ToolRefusal(
            `The search took more than ${timeoutMs / 1000} seconds and was stopped. Narrow path, or use a simpler pattern.`,
          );
        }
        if (error instanceof GitError && error.kind === "too-much") {
          throw new ToolRefusal(
            "The search matched more than Sift reads. Narrow path, or use a more specific pattern.",
          );
        }
        // git grep ends with an error and no message when nothing matches.
        if (error instanceof ToolRefusal && error.message === "git grep failed.") {
          return "No matches.\n";
        }
        throw error;
      }
      // Each line starts with "<commit>:".
      const lines = found
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => line.slice(context.headSha.length + 1));
      if (lines.length === 0) return "No matches.\n";
      const shown = lines
        .slice(0, max)
        .map((line) => (line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS)}…` : line));
      const more =
        lines.length > max
          ? `\n[${max} of ${lines.length} matching lines. Narrow path or the pattern, or raise maxResults (at most ${SEARCH_MAX}).]\n`
          : "";
      return paged(`${shown.join("\n")}\n${more}`, undefined);
    },
  };
}

function flag(value: unknown, label: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new ToolRefusal(`${label} must be true or false.`);
  return value;
}

/**
 * A glob as a function of a path written with "/". `*` and `?` stay within a
 * name, `**` crosses folders, and a glob without "/" is tried on the file
 * name alone. It fills a table of pattern positions by path positions once,
 * so the time it takes is the pattern's length times the path's, whatever the
 * pattern: nothing is tried twice.
 */
export function globOf(input: unknown): (path: string) => boolean {
  if (typeof input !== "string" || input === "") throw new ToolRefusal("pattern must be text.");
  if (input.length > GLOB_CHARS || /[\0\n\r]/.test(input)) {
    throw new ToolRefusal(`pattern must be one line of at most ${GLOB_CHARS} characters.`);
  }
  if (input.startsWith("/") || input.split("/").includes("..")) {
    throw new ToolRefusal("pattern must stay inside the folder listed.");
  }
  type Token = { kind: "text"; text: string } | { kind: "one" | "name" | "any" | "folders" };
  const tokens: Token[] = [];
  for (let i = 0; i < input.length;) {
    if (input.startsWith("**/", i)) {
      tokens.push({ kind: "folders" });
      i += 3;
    } else if (input.startsWith("**", i)) {
      tokens.push({ kind: "any" });
      i += 2;
    } else if (input[i] === "*") {
      tokens.push({ kind: "name" });
      i++;
    } else if (input[i] === "?") {
      tokens.push({ kind: "one" });
      i++;
    } else {
      const last = tokens.at(-1);
      if (last?.kind === "text") last.text += input[i];
      else tokens.push({ kind: "text", text: input[i] ?? "" });
      i++;
    }
  }
  const nameOnly = !input.includes("/");
  return (path) => {
    const subject = nameOnly ? path.slice(path.lastIndexOf("/") + 1) : path;
    const length = subject.length;
    // slash[c]: where the first "/" at or after c is; -1 when there is none.
    const slash = new Int32Array(length + 1).fill(-1);
    for (let c = length - 1; c >= 0; c--) {
      slash[c] = subject[c] === "/" ? c : (slash[c + 1] ?? -1);
    }
    // after[c]: whether the tokens after this one match the subject from c on.
    let after = new Uint8Array(length + 2);
    after[length] = 1;
    for (let t = tokens.length - 1; t >= 0; t--) {
      const token = tokens[t];
      const here = new Uint8Array(length + 2);
      for (let c = length; c >= 0; c--) {
        let ok: boolean;
        if (!token) ok = false;
        else if (token.kind === "text") {
          ok = subject.startsWith(token.text, c) && after[c + token.text.length] === 1;
        } else if (token.kind === "one") {
          ok = c < length && subject[c] !== "/" && after[c + 1] === 1;
        } else if (token.kind === "folders") {
          // No folder, or one whole folder and then the same again.
          const at = slash[c] ?? -1;
          ok = after[c] === 1 || (at >= 0 && here[at + 1] === 1);
        } else {
          // Nothing, or one more character and then the same again.
          const more = c < length && (token.kind === "any" || subject[c] !== "/");
          ok = after[c] === 1 || (more && here[c + 1] === 1);
        }
        here[c] = ok ? 1 : 0;
      }
      after = here;
    }
    return after[0] === 1;
  };
}

// ---------------------------------------------------------------------------
// The run's inputs.

function inputTool(context: RunToolContext, folders: { input: string; skill: string }): McpTool {
  const rootOf = (file: string): { root: string; rest: string } =>
    file === "skill" || file.startsWith("skill/")
      ? { root: folders.skill, rest: file.slice("skill".length + 1) || "." }
      : { root: folders.input, rest: file };
  return {
    name: "input",
    description: [
      "Read one of the files Sift prepared for this triage. Without `file`: the list of them.",
      "- pr.json: the pull request's metadata, description and commits.",
      "- pr.diff: the diff, as it is. `annotate` gives the same diff with the line numbers the validator checks.",
      "- guidance/…: the owners' guidance files as they are at the base of the pull request.",
      "- skill/…: the files of the triage skill.",
      "Long answers come in pages.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "Such as pr.json or guidance/CLAUDE.md" },
        page: { type: "integer", minimum: 1 },
      },
      additionalProperties: false,
    },
    call(args) {
      known(args, ["file", "page"]);
      if (args.file === undefined) {
        const files = [
          ...plainFiles(folders.input),
          ...plainFiles(folders.skill).map((file) => `skill/${file}`),
        ];
        return paged(files.join("\n") + "\n", args.page);
      }
      if (typeof args.file !== "string") throw new ToolRefusal("file must be a path.");
      const { root, rest } = rootOf(args.file.replace(/^\.\//, ""));
      const relative = insideInputs(root, rest, context);
      const target = nodePath.join(root, relative);
      let stat;
      try {
        stat = lstatSync(target);
      } catch {
        throw new ToolRefusal(
          `There is no input file ${args.file}. Call input without arguments for the list.`,
        );
      }
      if (!stat.isFile()) {
        throw new ToolRefusal(
          `${args.file} is not a file. Call input without arguments for the list.`,
        );
      }
      return paged(readFileSync(target, "utf8"), args.page);
    },
  };
}

function insideInputs(root: string, rest: string, context: RunToolContext): string {
  try {
    return pathInside(root, rest, "file", context.rules);
  } catch (error) {
    // safe-path's words are about the checkout.
    if (error instanceof ToolRefusal) {
      throw new ToolRefusal(error.message.replace("the checkout", "the run's inputs"));
    }
    throw error;
  }
}

/** The plain files under `root`, relative to it, sorted. Links are neither listed nor followed. */
function plainFiles(root: string, under = ""): string[] {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(nodePath.join(root, under), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = under ? `${under}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...plainFiles(root, path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

// ---------------------------------------------------------------------------
// The result. The model hands it to Sift; Sift is what writes the file.

const AFTER_PROBLEMS =
  "\nSift stores a triage only when the validator finds no problem. Fix these with `revise`, or `submit` the whole triage again.";

function store(context: RunToolContext, triage: unknown): string {
  // Written anew each time, so that whatever was at the path before is gone.
  rmSync(context.output, { force: true });
  writeFileSync(context.output, JSON.stringify(triage, null, 2) + "\n", { flag: "wx" });
  const verdict = verdictText(context);
  return verdict.ok ? verdict.text : verdict.text + AFTER_PROBLEMS;
}

function submitTool(context: RunToolContext): McpTool {
  return {
    name: "submit",
    description:
      "Hand the finished triage to Sift: the whole sift-triage.json as `triage`. This is how the result is delivered; there is no file to write. Sift validates it against the pull request's diff and answers OK with a summary, or lists every problem. After problems, correct the parts they name with `revise`.",
    inputSchema: {
      type: "object",
      properties: {
        triage: {
          type: "object",
          description: "The triage, as the schema in the skill's references/schema.md defines it",
        },
      },
      required: ["triage"],
      additionalProperties: false,
    },
    call(args) {
      known(args, ["triage"]);
      let triage = args.triage;
      if (typeof triage === "string") {
        try {
          triage = JSON.parse(triage);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          throw new ToolRefusal(`triage is not valid JSON, so nothing was taken: ${reason}`);
        }
      }
      if (!triage || typeof triage !== "object" || Array.isArray(triage)) {
        throw new ToolRefusal("triage must be the triage as a JSON object.");
      }
      return store(context, triage);
    },
  };
}

function reviseTool(context: RunToolContext): McpTool {
  return {
    name: "revise",
    description: [
      "Change parts of the triage you submitted, without sending all of it again. Sift applies the operations in order, validates the result and answers as `submit` does. When one operation cannot be applied, none is.",
      "Each operation has `op` (replace, add or remove), a `path` and, unless it removes, a `value`. `path` is a JSON Pointer into the triage: the validator's decisions[2].anchors[0].endLine is /decisions/2/anchors/0/endLine. `add` on a list inserts before that index; /- at the end appends.",
    ].join("\n"),
    inputSchema: {
      type: "object",
      properties: {
        operations: {
          type: "array",
          minItems: 1,
          maxItems: REVISE_MAX,
          items: {
            type: "object",
            properties: {
              op: { type: "string", enum: ["replace", "add", "remove"] },
              path: { type: "string" },
              value: {},
            },
            required: ["op", "path"],
            additionalProperties: false,
          },
        },
      },
      required: ["operations"],
      additionalProperties: false,
    },
    call(args) {
      known(args, ["operations"]);
      const operations = args.operations;
      if (!Array.isArray(operations) || operations.length === 0) {
        throw new ToolRefusal("operations must be a list of at least one operation.");
      }
      if (operations.length > REVISE_MAX) {
        throw new ToolRefusal(`operations may hold at most ${REVISE_MAX} operations.`);
      }
      let triage: unknown;
      try {
        // Not through a link: only Sift writes here, and it writes a plain file.
        if (!lstatSync(context.output).isFile()) throw new Error("not a file");
        triage = JSON.parse(readFileSync(context.output, "utf8"));
      } catch {
        throw new ToolRefusal(
          "There is no triage to revise yet. Call submit with the whole triage.",
        );
      }
      operations.forEach((operation, index) => {
        try {
          apply(triage, operation);
        } catch (error) {
          if (error instanceof ToolRefusal) {
            throw new ToolRefusal(
              `Operation ${index + 1} could not be applied, so nothing was changed: ${error.message}`,
            );
          }
          throw error;
        }
      });
      return store(context, triage);
    },
  };
}

/** Names that reach an object's prototype instead of a field of the triage. */
const NOT_A_FIELD = new Set(["__proto__", "constructor", "prototype"]);

/** Apply one operation to `document`, in place. */
function apply(document: unknown, operation: unknown): void {
  if (!operation || typeof operation !== "object" || Array.isArray(operation)) {
    throw new ToolRefusal("an operation is an object with op, path and value.");
  }
  const { op, path, value, ...rest } = operation as Record<string, unknown>;
  const extra = Object.keys(rest);
  if (extra.length > 0) throw new ToolRefusal(`unknown field(s): ${extra.join(", ")}.`);
  if (op !== "replace" && op !== "add" && op !== "remove") {
    throw new ToolRefusal('op must be "replace", "add" or "remove".');
  }
  if (typeof path !== "string" || !path.startsWith("/")) {
    throw new ToolRefusal('path must be a JSON Pointer that starts with "/", such as /risk/tier.');
  }
  if (op !== "remove" && value === undefined) throw new ToolRefusal(`${op} needs a value.`);
  const keys = path
    .slice(1)
    .split("/")
    .map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
  const bad = keys.find((key) => NOT_A_FIELD.has(key));
  if (bad !== undefined) throw new ToolRefusal(`${bad} is not a field of a triage.`);

  let parent: unknown = document;
  for (const key of keys.slice(0, -1)) {
    parent = child(parent, key, path);
  }
  const key = keys.at(-1) ?? "";
  if (Array.isArray(parent)) {
    if (op === "add" && key === "-") {
      parent.push(value);
      return;
    }
    const index = indexOf(key, path);
    const limit = op === "add" ? parent.length : parent.length - 1;
    if (index > limit) {
      throw new ToolRefusal(`${path}: the list has ${parent.length} item(s).`);
    }
    if (op === "add") parent.splice(index, 0, value);
    else if (op === "replace") parent[index] = value;
    else parent.splice(index, 1);
    return;
  }
  if (!parent || typeof parent !== "object") {
    throw new ToolRefusal(`${path}: what holds it is neither an object nor a list.`);
  }
  const fields = parent as Record<string, unknown>;
  if (op !== "add" && !Object.hasOwn(fields, key)) {
    throw new ToolRefusal(`${path} does not exist; use add to create it.`);
  }
  if (op === "remove") Reflect.deleteProperty(fields, key);
  else fields[key] = value;
}

function child(parent: unknown, key: string, path: string): unknown {
  if (Array.isArray(parent)) {
    const index = indexOf(key, path);
    if (index >= parent.length) {
      throw new ToolRefusal(`${path}: the list at ${key} has ${parent.length} item(s).`);
    }
    return parent[index];
  }
  if (parent && typeof parent === "object" && Object.hasOwn(parent, key)) {
    return (parent as Record<string, unknown>)[key];
  }
  throw new ToolRefusal(`${path}: there is no ${key} on the way there.`);
}

function indexOf(key: string, path: string): number {
  if (!/^(0|[1-9]\d{0,8})$/.test(key)) {
    throw new ToolRefusal(`${path}: ${key} is not a position in a list.`);
  }
  return Number(key);
}
