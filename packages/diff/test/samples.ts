// Small hand-written diffs, one per special case. All content is made up.
// Written as line arrays so that tabs and backslashes stay visible.

const lines = (...rows: string[]) => rows.join("\n") + "\n";

export const DELETED_FILE = lines(
  "diff --git a/src/legacy.ts b/src/legacy.ts",
  "deleted file mode 100644",
  "index de09a7b..0000000",
  "--- a/src/legacy.ts",
  "+++ /dev/null",
  "@@ -1,3 +0,0 @@",
  "-export function legacyTotal(a: number, b: number): number {",
  "-  return a + b;",
  "-}",
);

export const ADDED_FILE = lines(
  "diff --git a/src/added.ts b/src/added.ts",
  "new file mode 100644",
  "index 0000000..7ee9a95",
  "--- /dev/null",
  "+++ b/src/added.ts",
  "@@ -0,0 +1 @@",
  "+export const NEW = true;",
);

export const EMPTY_ADDED_FILE = lines(
  "diff --git a/src/empty.ts b/src/empty.ts",
  "new file mode 100644",
  "index 0000000..e69de29",
);

export const PURE_RENAME = lines(
  "diff --git a/src/before.ts b/src/renamed.ts",
  "similarity index 100%",
  "rename from src/before.ts",
  "rename to src/renamed.ts",
);

export const RENAME_WITH_CHANGES = lines(
  "diff --git a/src/moved-from.ts b/src/moved-to.ts",
  "similarity index 82%",
  "rename from src/moved-from.ts",
  "rename to src/moved-to.ts",
  "index c20ba6f..a3ae536 100644",
  "--- a/src/moved-from.ts",
  "+++ b/src/moved-to.ts",
  "@@ -3,5 +3,5 @@ export function round(n: number): number {",
  " }",
  " ",
  " export function floor(n: number): number {",
  "-  return Math.floor(n);",
  "+  return Math.trunc(n);",
  " }",
);

export const COPIED_FILE = lines(
  "diff --git a/src/template.ts b/src/copy.ts",
  "similarity index 100%",
  "copy from src/template.ts",
  "copy to src/copy.ts",
);

export const BINARY_ADDED = lines(
  "diff --git a/assets/logo.png b/assets/logo.png",
  "new file mode 100644",
  "index 0000000..98a2343",
  "Binary files /dev/null and b/assets/logo.png differ",
);

export const BINARY_CHANGED = lines(
  "diff --git a/assets/icon.png b/assets/icon.png",
  "index aa73425..c0fe92b 100644",
  "Binary files a/assets/icon.png and b/assets/icon.png differ",
);

export const BINARY_DELETED = lines(
  "diff --git a/assets/old.png b/assets/old.png",
  "deleted file mode 100644",
  "index 86feb0e..0000000",
  "Binary files a/assets/old.png and /dev/null differ",
);

export const GIT_BINARY_PATCH = lines(
  "diff --git a/assets/dot.png b/assets/dot.png",
  "new file mode 100644",
  "index 0000000000000000000000000000000000000000..98a2343f1c2d",
  "GIT binary patch",
  "literal 19",
  "ac${NkU|;(_Mqt1o$jHUd0Rjq2KnVZ=",
  "",
  "literal 0",
  "HcmV?d00001",
  "",
);

export const MODE_CHANGE_ONLY = lines(
  "diff --git a/scripts/deploy.sh b/scripts/deploy.sh",
  "old mode 100644",
  "new mode 100755",
);

export const MODE_CHANGE_WITH_CONTENT = lines(
  "diff --git a/scripts/build.sh b/scripts/build.sh",
  "old mode 100644",
  "new mode 100755",
  "index 75adf17..d0d0e35",
  "--- a/scripts/build.sh",
  "+++ b/scripts/build.sh",
  "@@ -1,2 +1,3 @@",
  " #!/bin/sh",
  "+set -e",
  " echo build",
);

/** The old file ends without a newline, and so does the new one. */
export const NO_NEWLINE_BOTH = lines(
  "diff --git a/docs/no-newline.txt b/docs/no-newline.txt",
  "index b7a5282..3a5c767 100644",
  "--- a/docs/no-newline.txt",
  "+++ b/docs/no-newline.txt",
  "@@ -1,3 +1,3 @@",
  " first",
  " second",
  "-third",
  "\\ No newline at end of file",
  "+fourth",
  "\\ No newline at end of file",
);

/** Only the new file ends without a newline. The marker follows the last line of the hunk. */
export const NO_NEWLINE_NEW_ONLY = lines(
  "diff --git a/docs/gains-no-newline.txt b/docs/gains-no-newline.txt",
  "index fbbee86..91896af 100644",
  "--- a/docs/gains-no-newline.txt",
  "+++ b/docs/gains-no-newline.txt",
  "@@ -1,2 +1,2 @@",
  " alpha",
  "-beta",
  "+beta",
  "\\ No newline at end of file",
);

/** Removed and added lines whose text makes them look like "---" and "+++" file lines. */
export const LINES_LIKE_HEADERS = lines(
  "diff --git a/docs/query.sql b/docs/query.sql",
  "index d1eb90f..dd474bb 100644",
  "--- a/docs/query.sql",
  "+++ b/docs/query.sql",
  "@@ -1,3 +1,3 @@",
  "--- old comment",
  " SELECT 1;",
  "-++ marker",
  "+++ marker two",
  "+-- new comment",
);

/** git ends a file name that contains a space with a tab. */
export const PATH_WITH_SPACE = lines(
  "diff --git a/docs/with space.md b/docs/with space.md",
  "index ce01362..c7c7da3 100644",
  "--- a/docs/with space.md\t",
  "+++ b/docs/with space.md\t",
  "@@ -1 +1 @@",
  "-hello",
  "+hello there",
);

/** git quotes a path with non-ASCII bytes and writes them as octal escapes. */
export const QUOTED_PATH = lines(
  'diff --git "a/docs/caf\\303\\251.md" "b/docs/caf\\303\\251.md"',
  "index 1cd909e..e22f569 100644",
  '--- "a/docs/caf\\303\\251.md"',
  '+++ "b/docs/caf\\303\\251.md"',
  "@@ -1 +1 @@",
  "-bonjour",
  "+bonjour à tous",
);

/** Two changes in one hunk; the second is a removal that ends the hunk. */
export const REMOVAL_ENDS_HUNK = lines(
  "diff --git a/src/keep.ts b/src/keep.ts",
  "index 21db1e5..4b0fd9e 100644",
  "--- a/src/keep.ts",
  "+++ b/src/keep.ts",
  "@@ -1,8 +1,6 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 20;",
  " const c = 3;",
  " const d = 4;",
  " const e = 5;",
  " const f = 6;",
  "-const g = 7;",
  "-const h = 8;",
);

/** Two hunks with a gap between them. */
export const TWO_HUNKS = lines(
  "diff --git a/src/steps.ts b/src/steps.ts",
  "index 1111111..2222222 100644",
  "--- a/src/steps.ts",
  "+++ b/src/steps.ts",
  "@@ -1,3 +1,4 @@",
  " one();",
  "+oneAndAHalf();",
  " two();",
  " three();",
  "@@ -10,3 +11,2 @@ function later() {",
  " ten();",
  "-eleven();",
  " twelve();",
);

/** Output of plain `diff -u`: no "diff --git" line, timestamps after the names. */
export const PLAIN_UNIFIED = lines(
  "--- a/notes.txt\t2026-11-24 10:12:00.000000000 +0000",
  "+++ b/notes.txt\t2026-11-24 15:40:00.000000000 +0000",
  "@@ -1,2 +1,2 @@",
  " keep",
  "-drop",
  "+add",
  "--- a/other.txt\t2026-11-24 10:12:00.000000000 +0000",
  "+++ b/other.txt\t2026-11-24 15:40:00.000000000 +0000",
  "@@ -1 +1 @@",
  "-x",
  "+y",
);
