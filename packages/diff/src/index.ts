export type {
  DiffFile,
  DiffFileStatus,
  DiffHunk,
  DiffLine,
  DiffLineKind,
  DiffSide,
  ParsedDiff,
} from "./model.ts";
export { allLines, findFile, parseDiff, unquotePath } from "./parse.ts";
export {
  MAX_MISSING_REPORTED,
  hasLines,
  hunkBounds,
  linesInRange,
  resolveRange,
  visibleLineNumbers,
  type ResolveRangeResult,
} from "./range.ts";
