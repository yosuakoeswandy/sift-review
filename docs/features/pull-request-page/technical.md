# The pull request page: technical

The page joins two sources: the pull request read live from GitHub, and what Sift stored about it (triage, diff, answers, marks, pending comments). Decisions: `docs/architecture.md` sections 6 and 10.

## Parts

| Part | Where |
|---|---|
| Server read | `apps/cli/src/pull-request-detail.ts`, with `triage-read.ts` for the stored triage and its state |
| API | `GET /api/repos/{owner}/{name}/pulls/{n}` and its diff, triage and run endpoints, in `apps/cli/src/api.ts` |
| Route | `apps/web/src/routes/pull-request.tsx` |
| Components | `apps/web/src/components/pull-request/` (`overview.tsx`, `merge-summary.tsx`, `commits-and-checks.tsx`, `tier-details.tsx`, `triage-control.tsx`) |
| View logic | `apps/web/src/lib/pr-view.ts`: notices, the conversation, decision views, merge summary cells |

## Live, with a short cache

Pull request detail is read from GitHub on request, not from the snapshot, so the page is never more than a few seconds behind. The server keeps each answer for ten seconds, enough for one page load's tabs to share it, and keeps the diffs of only the last ten pull requests looked at, because one can be megabytes. The page asks again every 30 seconds. On a server the cache is per person, because what GitHub returns depends on who asks.

Opening a pull request that Sift has not seen saves it to the snapshot, so it appears in the inbox's data and can be triaged.

## Large pull requests

GitHub refuses the diff of a pull request over 300 files or 20,000 lines. Sift then builds the diff from the list of files and their patches, and tells the page which files are missing.

## Which diff is shown

A triage is only meaningful against the diff it was validated against, which Sift stores. So the page distinguishes:

- **Current diff**: the pull request as it is now on GitHub.
- **Triaged diff**: the stored diff of the triage's head commit.

When the triage is of the current head, they are the same and the triage is drawn on it. When it is stale, Files changed shows the current diff without triage, and a link (`diff=triaged`) opens the triaged diff with the triage and without review threads, whose line numbers belong to the current diff. Comments can only be written on the current diff.

## Merge summary

Each cell states what GitHub reports: check runs and statuses, unresolved threads, reviews and requested reviewers, and decisions answered from Sift's own table. It never concludes "ready to merge": branch protection and rulesets are not in the data Sift reads.

## URL state

Like GitHub, the path is `/{owner}/{repo}/pull/{number}`. The query string holds the tab (`tab`), the files view (`view=walkthrough`), the layout (`layout=split`) and the triaged diff (`diff=triaged`). The fragment holds a place: `#R55:path` for a new-file line, `#L…` for an old-file line, `#file:path`, `#step:id`. Links to a place open file order, except links from decision anchors, which keep the current view.

## Rendering

The description and comments are GitHub Markdown, rendered by Sift's own renderer (`components/markdown.tsx`), which makes no request to any other host. Every string from the triage is plain text, never Markdown or HTML, because pull request content can steer what the agent writes.
