// Parser for unified diffs in git's format, as printed by `git diff` and `gh pr diff`.

import type { DiffFile, DiffFileStatus, DiffHunk, DiffLine, ParsedDiff } from "./model.ts";

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

interface FileBuilder {
  /** Paths from the "diff --git" line; only used when no other line names the file. */
  headerOld: string | null;
  headerNew: string | null;
  /** Paths from "---"/"+++", "rename", "copy" and "Binary files" lines. */
  oldPath: string | null;
  newPath: string | null;
  added: boolean;
  deleted: boolean;
  renamed: boolean;
  copied: boolean;
  binary: boolean;
  oldMode: string | null;
  newMode: string | null;
  similarity: number | null;
  /** True once the "+++" line has been read, so a later "---" starts another file. */
  sawNewFileLine: boolean;
  hunks: DiffHunk[];
}

function newBuilder(): FileBuilder {
  return {
    headerOld: null,
    headerNew: null,
    oldPath: null,
    newPath: null,
    added: false,
    deleted: false,
    renamed: false,
    copied: false,
    binary: false,
    oldMode: null,
    newMode: null,
    similarity: null,
    sawNewFileLine: false,
    hunks: [],
  };
}

/**
 * Undo git's quoting of unusual paths: "caf\303\251.txt" -> café.txt.
 * Returns the input unchanged when it is not quoted.
 */
export function unquotePath(raw: string): string {
  if (raw.length < 2 || !raw.startsWith('"') || !raw.endsWith('"')) return raw;
  const body = raw.slice(1, -1);
  const bytes: number[] = [];
  const encoder = new TextEncoder();
  for (let i = 0; i < body.length; i++) {
    const ch = body.charAt(i);
    if (ch !== "\\") {
      // Take the whole code point, so a surrogate pair is encoded as one character.
      const point = String.fromCodePoint(body.codePointAt(i) ?? 0);
      bytes.push(...encoder.encode(point));
      i += point.length - 1;
      continue;
    }
    const next = body.charAt(++i);
    if (next >= "0" && next <= "7") {
      let octal = next;
      while (octal.length < 3 && body.charAt(i + 1) >= "0" && body.charAt(i + 1) <= "7") {
        octal += body.charAt(++i);
      }
      bytes.push(parseInt(octal, 8) & 0xff);
    } else {
      const simple: Record<string, number> = {
        n: 10,
        t: 9,
        r: 13,
        a: 7,
        b: 8,
        f: 12,
        v: 11,
        '"': 34,
        "\\": 92,
      };
      bytes.push(simple[next] ?? next.charCodeAt(0));
    }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}

function stripPrefix(path: string, prefix: "a/" | "b/"): string {
  return path.startsWith(prefix) ? path.slice(2) : path;
}

/** The path on a "---" or "+++" line; null for /dev/null. */
function fileLinePath(rest: string, prefix: "a/" | "b/"): string | null {
  let raw = rest;
  if (raw.startsWith('"')) {
    const end = closingQuote(raw);
    if (end > 0) raw = raw.slice(0, end + 1);
  } else {
    // A tab ends the name; plain `diff -u` puts a timestamp after it.
    const tab = raw.indexOf("\t");
    if (tab >= 0) raw = raw.slice(0, tab);
  }
  const path = unquotePath(raw.trim());
  return path === "/dev/null" ? null : stripPrefix(path, prefix);
}

/** Index of the quote that closes a string starting with a quote, or -1. */
function closingQuote(text: string): number {
  for (let i = 1; i < text.length; i++) {
    if (text.charAt(i) === "\\") i++;
    else if (text.charAt(i) === '"') return i;
  }
  return -1;
}

/** Old and new path from the text after "diff --git ". Used only as a fallback. */
function headerPaths(rest: string): [string | null, string | null] {
  if (rest.startsWith('"')) {
    const end = closingQuote(rest);
    if (end < 0) return [null, null];
    const second = rest.slice(end + 1).trim();
    return [stripPrefix(unquotePath(rest.slice(0, end + 1)), "a/"), secondPath(second)];
  }
  const quoted = rest.indexOf(' "');
  if (quoted >= 0 && rest.endsWith('"')) {
    return [stripPrefix(rest.slice(0, quoted), "a/"), secondPath(rest.slice(quoted + 1))];
  }
  // "a/P b/P" with the same P on both sides, which is how git prints every
  // file that is not renamed. Splitting in the middle is safe for paths with spaces.
  const half = (rest.length - 5) / 2;
  if (Number.isInteger(half) && half > 0) {
    const first = rest.slice(2, 2 + half);
    if (rest.startsWith("a/") && rest.slice(2 + half) === ` b/${first}`) return [first, first];
  }
  const split = rest.indexOf(" b/");
  if (split < 0) return [null, null];
  return [stripPrefix(rest.slice(0, split), "a/"), rest.slice(split + 3)];
}

function secondPath(raw: string): string | null {
  if (!raw) return null;
  return stripPrefix(unquotePath(raw), "b/");
}

/** Paths from "Binary files a/x and b/y differ"; /dev/null becomes null. */
function binaryPaths(line: string): [string | null, string | null] | null {
  const m = /^Binary files (.+) and (.+) differ$/.exec(line);
  if (!m || m[1] === undefined || m[2] === undefined) return null;
  const side = (raw: string, prefix: "a/" | "b/") => {
    const path = unquotePath(raw);
    return path === "/dev/null" ? null : stripPrefix(path, prefix);
  };
  return [side(m[1], "a/"), side(m[2], "b/")];
}

function finish(b: FileBuilder): DiffFile | null {
  const oldPath = b.oldPath ?? b.headerOld;
  const newPath = b.newPath ?? b.headerNew;
  const path = b.deleted ? (oldPath ?? newPath) : (newPath ?? oldPath);
  if (path === null) return null;

  let status: DiffFileStatus = "modified";
  if (b.added) status = "added";
  else if (b.deleted) status = "deleted";
  else if (b.renamed) status = "renamed";
  else if (b.copied) status = "copied";

  let additions = 0;
  let deletions = 0;
  for (const hunk of b.hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "add") additions++;
      else if (line.kind === "del") deletions++;
    }
  }
  const moved = status === "renamed" || status === "copied";
  return {
    path,
    oldPath: moved && oldPath !== null && oldPath !== path ? oldPath : null,
    status,
    binary: b.binary,
    oldMode: b.oldMode,
    newMode: b.newMode,
    similarity: b.similarity,
    additions,
    deletions,
    hunks: b.hunks,
  };
}

/**
 * Parse unified diff text into files, hunks and lines.
 *
 * Handles added, deleted, renamed and copied files, binary files, mode
 * changes, empty files, quoted paths and the "\ No newline at end of file"
 * marker. Text the parser does not recognise is skipped; it never throws.
 */
export function parseDiff(text: string): ParsedDiff {
  const files: DiffFile[] = [];
  let cur: FileBuilder | null = null;
  let hunk: DiffHunk | null = null;
  // Lines the open hunk still expects on each side, from its header.
  let oldLeft = 0;
  let newLeft = 0;
  let oldNo = 0;
  let newNo = 0;
  let last: DiffLine | null = null;

  const closeFile = () => {
    if (cur) {
      const file = finish(cur);
      if (file) files.push(file);
    }
    cur = null;
    hunk = null;
    oldLeft = 0;
    newLeft = 0;
    last = null;
  };

  for (const rawLine of text.split("\n")) {
    if (hunk && (oldLeft > 0 || newLeft > 0)) {
      const marker = rawLine.charAt(0);
      const content = rawLine.slice(1);
      let line: DiffLine | null = null;
      if (marker === "+" && newLeft > 0) {
        line = { kind: "add", oldLine: null, newLine: newNo++, text: content };
        newLeft--;
      } else if (marker === "-" && oldLeft > 0) {
        line = { kind: "del", oldLine: oldNo++, newLine: null, text: content };
        oldLeft--;
      } else if ((marker === " " || rawLine === "") && oldLeft > 0 && newLeft > 0) {
        // Some tools strip the single space of an empty context line.
        line = { kind: "context", oldLine: oldNo++, newLine: newNo++, text: content };
        oldLeft--;
        newLeft--;
      } else if (marker === "\\") {
        if (last) last.noNewline = true;
        continue;
      }
      if (line) {
        hunk.lines.push(line);
        last = line;
        continue;
      }
      // Not a hunk line: the hunk is shorter than its header says. Read the line as a header.
      oldLeft = 0;
      newLeft = 0;
    }

    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;

    if (line.startsWith("\\")) {
      // The marker for the last line of a hunk arrives after the hunk is complete.
      if (last) last.noNewline = true;
      continue;
    }
    last = null;

    if (line.startsWith("diff --git ")) {
      closeFile();
      cur = newBuilder();
      [cur.headerOld, cur.headerNew] = headerPaths(line.slice("diff --git ".length));
      continue;
    }
    if (line.startsWith("--- ")) {
      // Plain `diff -u` output has no "diff --git" line; "---" then starts the file.
      if (!cur || cur.sawNewFileLine) {
        closeFile();
        cur = newBuilder();
      }
      const path = fileLinePath(line.slice(4), "a/");
      if (path === null) cur.added = true;
      else cur.oldPath ??= path;
      hunk = null;
      continue;
    }
    if (!cur) continue;

    if (line.startsWith("+++ ")) {
      const path = fileLinePath(line.slice(4), "b/");
      if (path === null) cur.deleted = true;
      else cur.newPath ??= path;
      cur.sawNewFileLine = true;
      hunk = null;
      continue;
    }

    const hunkHeader = HUNK_HEADER.exec(line);
    if (hunkHeader) {
      oldNo = Number(hunkHeader[1]);
      oldLeft = hunkHeader[2] === undefined ? 1 : Number(hunkHeader[2]);
      newNo = Number(hunkHeader[3]);
      newLeft = hunkHeader[4] === undefined ? 1 : Number(hunkHeader[4]);
      hunk = {
        oldStart: oldNo,
        oldLines: oldLeft,
        newStart: newNo,
        newLines: newLeft,
        section: hunkHeader[5] ?? "",
        lines: [],
      };
      cur.hunks.push(hunk);
      continue;
    }

    if (line.startsWith("old mode ")) cur.oldMode = line.slice("old mode ".length).trim();
    else if (line.startsWith("new mode ")) cur.newMode = line.slice("new mode ".length).trim();
    else if (line.startsWith("new file mode ")) {
      cur.added = true;
      cur.newMode = line.slice("new file mode ".length).trim();
    } else if (line.startsWith("deleted file mode ")) {
      cur.deleted = true;
      cur.oldMode = line.slice("deleted file mode ".length).trim();
    } else if (line.startsWith("similarity index ")) {
      const percent = parseInt(line.slice("similarity index ".length), 10);
      cur.similarity = Number.isNaN(percent) ? null : percent;
    } else if (line.startsWith("rename from ")) {
      cur.renamed = true;
      cur.oldPath = unquotePath(line.slice("rename from ".length));
    } else if (line.startsWith("rename to ")) {
      cur.renamed = true;
      cur.newPath = unquotePath(line.slice("rename to ".length));
    } else if (line.startsWith("copy from ")) {
      cur.copied = true;
      cur.oldPath = unquotePath(line.slice("copy from ".length));
    } else if (line.startsWith("copy to ")) {
      cur.copied = true;
      cur.newPath = unquotePath(line.slice("copy to ".length));
    } else if (line.startsWith("index ")) {
      // "index 51690de..9795d60 100644": the mode is given when it did not change.
      const mode = /^index \S+ (\d{6})$/.exec(line)?.[1];
      if (mode !== undefined) {
        cur.oldMode ??= mode;
        cur.newMode ??= mode;
      }
    } else if (line.startsWith("Binary files ")) {
      cur.binary = true;
      const paths = binaryPaths(line);
      if (paths) {
        cur.oldPath ??= paths[0];
        cur.newPath ??= paths[1];
      }
    } else if (line === "GIT binary patch") {
      cur.binary = true;
    }
  }
  closeFile();
  return { files };
}

/** The file with this path, or undefined. */
export function findFile(diff: ParsedDiff, path: string): DiffFile | undefined {
  return diff.files.find((file) => file.path === path);
}

/** All lines of a file in diff order. */
export function allLines(file: DiffFile): DiffLine[] {
  return file.hunks.flatMap((hunk) => hunk.lines);
}
