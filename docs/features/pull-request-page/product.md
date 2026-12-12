# The pull request page

Opening a pull request in Sift shows it as GitHub would, with the triage added. Its address is the GitHub address with Sift's host: `http://localhost:7438/acme/shop/pull/88`.

## The header

- Title, state (open, draft, merged, closed), branch line and labels.
- The **risk tier**. Click it for the headline, the reasons, the sensitive areas the pull request touches, and which commit was triaged. When the triage is from an older commit, it says so. See [risk and attention](../risk-and-attention/product.md).
- The control for triage: **Triage this pull request** when there is none, **Analyzing** with progress while one runs (where you can cancel it), **Run again** to make a new one, **Try again** after a failure. See [triage runs](../triage-runs/product.md).
- Tabs: **Overview**, **Commits**, **Checks** and **Files changed**, the last with the number of lines changed.

## Overview

Top to bottom:

1. **Notices** about the triage: it is from an older commit, a new one is running, or the last run failed and why.
2. **Merge summary**, four cells you can open:
   - **Checks**: passed, failed, running, with each check listed.
   - **Comments**: unresolved review threads.
   - **Approvals**: who approved, who requested changes, whose review is requested.
   - **Decisions**: how many are answered.

   It states what GitHub reports. It never says "ready to merge", because Sift cannot see your repository's branch rules.
3. **Description**, as the author wrote it.
4. **Decisions**: one card per decision the triage found, to agree with, discuss or confirm. See [decisions](../decisions/product.md).
5. **Conversation**: comments, reviews and review threads together, oldest first. Filter to All, Unresolved, or Yours. Reply to a thread, resolve it, or write a comment on the pull request at the bottom. See [comments and reviews](../comments-and-reviews/product.md).
6. **Sidebar**: reviewers, assignees, labels and participants.

## Commits and Checks

**Commits** lists the pull request's commits by day. **Checks** lists the check runs and statuses of the latest commit with their results.

## Files changed

The diff, file by file with the triage's attention levels, or as a walkthrough in reading order. See [files changed](../files-changed/product.md) and [walkthrough](../walkthrough/product.md).

## Staying current

The page asks GitHub again every half minute, so new comments, checks and pushes appear on their own. When someone pushes, the triage becomes stale: Sift shows a notice, starts a triage of the new commit (unless the last one failed or the pull request is closed), and keeps the old one until the new one is ready.

Anything you are typing (a comment, a reply, your review) survives a refresh, a failed send and reloading the tab.

## Links

You can link to a place on the page and send it to someone using the same Sift: a tab, the walkthrough, a file, a line, or a step. A GitHub link to a page beneath a pull request (such as its files) opens the pull request.
