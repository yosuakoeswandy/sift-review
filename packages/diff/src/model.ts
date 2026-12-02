// The diff model. Plain JSON data, so the server can send it to the web app as is.

/** GitHub's review-comment convention: LEFT is the old file, RIGHT is the new file. */
export type DiffSide = "LEFT" | "RIGHT";

export type DiffLineKind = "context" | "add" | "del";

export interface DiffLine {
  kind: DiffLineKind;
  /** Line number in the old file; null for an added line. */
  oldLine: number | null;
  /** Line number in the new file; null for a removed line. */
  newLine: number | null;
  /** The line without its leading marker and without its line ending. */
  text: string;
  /** True when the diff says this line has no newline at the end of the file. */
  noNewline?: true;
}

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** The text after the second "@@" of the hunk header, usually the enclosing function. */
  section: string;
  lines: DiffLine[];
}

export type DiffFileStatus = "added" | "deleted" | "modified" | "renamed" | "copied";

export interface DiffFile {
  /**
   * The path that identifies the file in a triage: the new path, or the old
   * path for a deleted file.
   */
  path: string;
  /** The path before the change, when the file was renamed or copied; otherwise null. */
  oldPath: string | null;
  status: DiffFileStatus;
  /** True for a binary file. A binary file has no hunks. */
  binary: boolean;
  /** File mode before the change, for example "100644"; null when the diff does not say. */
  oldMode: string | null;
  /** File mode after the change; differs from oldMode when the change includes a mode change. */
  newMode: string | null;
  /** Similarity in percent for a rename or copy; otherwise null. */
  similarity: number | null;
  additions: number;
  deletions: number;
  /** Empty for a binary file, a pure rename, a mode-only change and an empty file. */
  hunks: DiffHunk[];
}

export interface ParsedDiff {
  files: DiffFile[];
}
