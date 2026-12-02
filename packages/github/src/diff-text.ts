// A unified diff put together from GitHub's list of changed files, for pull
// requests that are too large for GitHub to send as one diff.

export interface RestFile {
  filename: string;
  previous_filename?: string;
  status: string;
  /** The file's blob; of a removed file, the one that was removed. */
  sha?: string | null;
  additions: number;
  deletions: number;
  changes: number;
  /** Missing for a binary file and for a file whose change is too large. */
  patch?: string;
}

/** Git's id of a blob without content. */
const EMPTY_BLOB = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

/** A path as git prints it in a header: quoted when it holds a character that would end or split it. */
function headerPath(prefix: string, path: string): string {
  const full = prefix + path;
  // eslint-disable-next-line no-control-regex
  if (!/["\\\x00-\x1f\x7f]/.test(full)) return full;
  let out = "";
  for (const ch of full) {
    const code = ch.charCodeAt(0);
    if (ch === '"' || ch === "\\") out += `\\${ch}`;
    else if (code < 0x20 || code === 0x7f) out += `\\${code.toString(8).padStart(3, "0")}`;
    else out += ch;
  }
  return `"${out}"`;
}

export interface DiffText {
  text: string;
  /** Files that are in the text without their lines, because GitHub did not send them. */
  omittedPaths: string[];
}

/** What GitHub's file list says, as unified diff text. File modes are not known. */
export function diffFromFiles(files: RestFile[]): DiffText {
  const omittedPaths: string[] = [];
  let text = "";
  for (const file of files) {
    const added = file.status === "added" || file.status === "copied";
    const removed = file.status === "removed";
    const oldName = file.previous_filename ?? file.filename;
    const oldPath = headerPath("a/", oldName);
    const newPath = headerPath("b/", file.filename);

    text += `diff --git ${oldPath} ${newPath}\n`;
    if (added) text += "new file mode 100644\n";
    else if (removed) text += "deleted file mode 100644\n";
    else if (file.status === "renamed") {
      text += `rename from ${headerPath("", oldName)}\nrename to ${headerPath("", file.filename)}\n`;
    }

    if (file.patch) {
      text += `--- ${added ? "/dev/null" : oldPath}\n+++ ${removed ? "/dev/null" : newPath}\n`;
      text += file.patch.endsWith("\n") ? file.patch : `${file.patch}\n`;
    } else if (file.changes > 0) {
      omittedPaths.push(file.filename);
    } else if ((added || removed) && file.sha !== EMPTY_BLOB) {
      // Not empty, yet without lines: a binary file, or a copy without changes.
      omittedPaths.push(file.filename);
    } else if (file.status === "modified" || file.status === "changed") {
      // No lines changed, yet it is modified: a binary file or a mode change. The list does not say which.
      text += `Binary files ${oldPath} and ${newPath} differ\n`;
    }
  }
  return { text, omittedPaths };
}
