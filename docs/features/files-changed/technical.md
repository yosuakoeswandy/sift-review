# Files changed: technical

The Files view renders a parsed diff with the triage's attention, focus ranges and decision anchors placed on its lines, plus GitHub's review threads, Sift's pending comments and GitHub's Viewed marks. Decisions: `docs/architecture.md` sections 8, 10 and 11.

## Parts

| Part | Where |
|---|---|
| Tab, view and layout switches, attention bar | `apps/web/src/components/pull-request/files-tab.tsx` |
| One file | `file-card.tsx`, `file-parts.tsx` |
| Lines, gutter, markers, focus bands, line selection | `diff-lines.tsx`; the lines under a drag and those of open forms come from `useSelectedLines` in `apps/web/src/lib/comments.ts` |
| Tree | `file-tree.tsx` |
| What goes on which line | `apps/web/src/lib/files-view.ts` |
| Diff parsing and ranges | `packages/diff` (`parseDiff`, `resolveRange`, `linesInRange`) |
| Viewed marks | GitHub GraphQL `markFileAsViewed` / `unmarkFileAsViewed` through `packages/github` |

## One implementation of line ranges

A triage names ranges as `(path, side, startLine, endLine)` in GitHub's review-comment convention: `RIGHT` is new-file numbers, `LEFT` old-file numbers. Placing one on concrete diff lines has a subtle rule: removed lines travel with the new-side line that follows them, so a RIGHT range covers the removed lines it replaces. `resolveRange` implements that rule once; the validator and every UI placement (focus bands, decision markers, walkthrough slices) call it. Neither side can drift from the other, so a range the validator accepted lands exactly where the agent meant.

## Which diff, which data

The view renders either the current diff or the stored diff of the triage ([pull request page](../pull-request-page/technical.md)):

| | Current diff | Triaged diff (`diff=triaged`) |
|---|---|---|
| When | Always available | When the triage is stale |
| Triage overlay | Only when the triage is of the current head | Yes |
| Review threads | Yes | No: their line numbers belong to the current diff |
| Commenting, Viewed | Yes | Disabled, with the reason |

This keeps the rule that nothing is drawn or written on lines the reader did not see.

## Viewed is GitHub's

Sift keeps no copy of Viewed marks. It writes them to GitHub and shows what GitHub returns on the next read, so github.com and Sift agree, and GitHub's own clearing of a mark after the file changes applies to both.

## Order and large diffs

Files are in the order of the diff; the tree lists folders first. Files open by default except deleted files, files over 400 changed lines and viewed files, so a large pull request does not render everything at once. When GitHub refuses a diff (over 300 files or 20,000 lines), the server builds it from the file list and the page names the files that are missing.

## Places in the URL

Every line, file and decision has an address in the fragment (`#R55:path`, `#L12:path`, `#file:path`), so a link opens the tab, scrolls to the place and opens its file.
