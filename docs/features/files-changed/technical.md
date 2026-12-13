# Files changed: technical

The Files view renders a parsed diff with the triage's attention, focus ranges and decision anchors placed on its lines, plus GitHub's review threads, Sift's pending comments and GitHub's Viewed marks. Decisions: `docs/architecture.md` sections 8, 10 and 11.

## Parts

| Part | Where |
|---|---|
| Tab, view and layout switches, attention bar | `apps/web/src/components/pull-request/files-tab.tsx` |
| One file | `file-card.tsx`, `file-parts.tsx` |
| Syntax colours | `apps/web/src/lib/highlight.ts` (what to highlight, the cache, `useHighlight`), `highlighter.ts` (Shiki, loaded on demand), `code-theme.ts` (the colours of the dark theme) |
| Lines, gutter, markers, focus bands, line selection | `diff-lines.tsx`; the lines under a drag and those of open forms come from `useSelectedLines` in `apps/web/src/lib/comments.ts` |
| Lines the diff leaves out | `apps/web/src/lib/expand.ts` (the gaps, what is shown of each, `useExpansion`), `expand-lines.tsx` (the bar and the lines); `apps/cli/src/file-lines.ts` and `fileText` in `packages/github` |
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

## Headers that stay in view

The header of a file card is `position: sticky` at the top of the window, which scrolls the page; the walkthrough's slices use the same header under their step's ([walkthrough](../walkthrough/technical.md)). Three things follow from that:

- The card clips its corners with `overflow: clip`, not `hidden`, which would make the card itself what the header sticks to.
- The header is opaque (`--card-header`) and above the lines. The line under it is a shadow that lies on the top border of what follows, so it shows once that border has scrolled away.
- Closing a card while its header is held at the top removes the lines the window was among. `useStayInView` (`jump.ts`) notes that before the change and scrolls the card back to the top after it. A card that is entirely above or below the window is left alone, so **Collapse skim/skip** moves nothing.

## Lines the diff leaves out

A diff has gaps: the lines before each hunk and after the last one. The page knows how long each gap is from the hunk headers, except the last, which only the file itself says. The first time the person asks for lines of a file, the page reads the whole file once, as it is at the commit the shown diff is of (the head, or the triaged commit in the triaged diff), from `GET /api/repos/{owner}/{name}/commits/{sha}/file?path=…`, and keeps it for the visit. What is shown of each gap is then only state in the page: so many lines from its start, under the hunk above, and so many from its end.

| Rule | Why |
|---|---|
| Only one side is read, the new one | An unchanged line is the same in both files; its old number is its new number less what the hunks above added |
| The file is checked against the diff before any of it is shown: every line of the diff must be where the diff says | Lines of another version of the file would be numbered wrongly. Shown as an error instead |
| Expanded lines take no comment, and a drag over them ends on the last line of the diff it crossed | Comments go on lines of the diff only (`docs/architecture.md`, section 11) |
| They are drawn with the file's notes but have none | The gutter keeps the same width as in the hunks |
| A hunk's header moves up with the lines shown above it, without the enclosing function it named | The function is that of the hunk's own first line |
| Added, deleted and binary files, and files without hunks, have no gaps | They are whole in the diff, or have no lines |

The server reads the file from GitHub's contents API as the person, in its raw format, so GitHub decides whether they may read it; the route is under the same check as every route of a repository. It takes a full commit id and a path with no step out of a folder, and refuses a file that is not text or is longer than 2,000,000 characters. Nothing is stored. In sample mode the file is the fixture's file before the pull request, read from its git bundle, with the diff of the asked commit applied, because the sample's later commits exist only as diffs.

Each run of expanded lines is highlighted on its own, like a hunk.

## Syntax colours

Every diff in the page (the Files view, walkthrough steps and decision cards) goes through `DiffRows`, which colours the lines when it is given the file's path. The language comes from the file name; an unknown one stays plain.

A diff has only pieces of a file, so each run of consecutive lines (one hunk, or a slice of one) is highlighted as two pieces of code: the old side, unchanged and removed lines, and the new side, unchanged and added lines. Removed lines take the old side's colours, added and unchanged lines the new side's. The highlighter does not see what comes before the run, so a comment or string that opens above it is not known. GitHub's own view highlights whole files; that needs both versions of every file from the API, which Sift does not fetch.

Shiki runs in the page with its JavaScript regex engine. Its default engine is WebAssembly, which the content security policy (`script-src 'self'`) does not allow. Shiki and each language are separate chunks, loaded the first time they are needed, so a page without a diff loads none of them. Each piece of code is tokenized in its own task, so the page stays responsive while a large diff is coloured. Lines show as plain text until their colours are ready, and the colours of each run are kept in memory for the rest of the visit. They are kept per run, so lines that a decision card or a walkthrough step shows on their own are coloured again in the whole hunk of the Files view. A language that failed to load is tried again the next time it is needed. Tokens are rendered as React elements, never as HTML, and a line whose tokens do not add up to its text stays plain. A run over 4,000 lines, and any line over 1,000 characters, is not highlighted.

In the light theme the colours are GitHub's. In the dark theme they are Sift's own (`apps/web/src/lib/code-theme.ts`): a few saturated colours on a nearly black surface, close to JetBrains Fleet's, with names, signs and brackets left in the text colour so that keywords, strings, values, functions, types and properties are what stands out. They are set on each token as CSS variables (`--code-light`, `--code-dark`) and chosen by the page's theme; a token in the theme's plain text colour keeps the page's text colour.

## Places in the URL

Every line, file and decision has an address in the fragment (`#R55:path`, `#L12:path`, `#file:path`), so a link opens the tab, scrolls to the place and opens its file.
