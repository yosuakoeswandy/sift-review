// The sift-annotate command: a diff with the old (L) and new (R) line number
// of every line, as skills/sift-pr-triage/scripts/annotate_diff.py prints it,
// but from @sift/diff, so its numbers are the ones the validator checks.

import { readFileSync } from "node:fs";
import { parseDiff, type DiffFile } from "@sift/diff";

export const ANNOTATE_USAGE = `Print a PR diff with the LEFT (old) and RIGHT (new) line number of every line.

Usage: sift-annotate <pr.diff> [path-substring]

Use the numbers printed here for focus ranges, anchors and slices. A file
without lines (binary, a pure rename, a mode change, an empty file) is listed
with what it is.`;

const blank = " ".repeat(5);

function describe(file: DiffFile): string | null {
  if (file.hunks.length > 0) return null;
  if (file.binary) return `(binary file, ${file.status})`;
  if (file.status === "renamed" || file.status === "copied") {
    return `(${file.status} from ${file.oldPath} without changes to its lines)`;
  }
  if (file.oldMode !== file.newMode && file.oldMode && file.newMode) {
    return `(mode ${file.oldMode} to ${file.newMode}, no lines changed)`;
  }
  return `(${file.status} empty file)`;
}

/** The annotated text of a diff, for the files whose path contains `want`. */
export function annotate(diffText: string, want?: string): string {
  const out: string[] = [];
  for (const file of parseDiff(diffText).files) {
    const paths = file.oldPath ? [file.path, file.oldPath] : [file.path];
    if (want !== undefined && !paths.some((p) => p.includes(want))) continue;
    out.push("", `=== ${file.path}`);
    if (file.oldPath && file.oldPath !== file.path) out.push(`    (from ${file.oldPath})`);
    const note = describe(file);
    if (note) out.push(`    ${note}`);
    for (const hunk of file.hunks) {
      const section = hunk.section ? ` ${hunk.section}` : "";
      out.push(
        `${blank} ${blank}  @@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@${section}`,
      );
      for (const line of hunk.lines) {
        const left = line.oldLine === null ? blank : `L${String(line.oldLine).padEnd(4)}`;
        const right = line.newLine === null ? blank : `R${String(line.newLine).padEnd(4)}`;
        const marker = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
        out.push(`${left} ${right}  ${marker}${line.text}`);
        if (line.noNewline) out.push(`${blank} ${blank}  \\ No newline at end of file`);
      }
    }
  }
  return out.join("\n") + "\n";
}

/**
 * Run the command.
 * @returns the exit code: 0 printed, 1 unreadable input, 2 wrong usage
 */
export function runAnnotate(
  args: string[],
  print: (text: string) => void = (t) => process.stdout.write(t),
): number {
  const [diffPath, want] = args;
  if (args.length < 1 || args.length > 2 || diffPath === undefined) {
    print(ANNOTATE_USAGE + "\n");
    return 2;
  }
  let text: string;
  try {
    text = readFileSync(diffPath, "utf8");
  } catch (error) {
    print(`Cannot read ${diffPath}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  print(annotate(text, want));
  return 0;
}
