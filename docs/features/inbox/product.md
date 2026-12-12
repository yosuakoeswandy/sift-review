# Inbox

The inbox is Sift's home page. It lists the open pull requests that involve you, with enough on each row to decide which one to open first.

## What is in it

- Pull requests you wrote.
- Pull requests that request your review, or your team's.
- Pull requests assigned to you.
- Pull requests you have reviewed.
- Every open pull request of a repository you added (see "Adding a repository" below).

## Reading a row

| On the row | What it tells you |
|---|---|
| Title | Opens the pull request in Sift |
| Risk tier | Low, medium or high. Click it to see the one-sentence headline and which commit was triaged. "Analyzing" while a triage runs; "Triage failed" when the last one failed; "(older commit)" when the triage is from before the latest push; the tier looks pending while a newer triage runs |
| Labels | The pull request's GitHub labels |
| Repository and number, author, updated time | Where it is and how fresh it is |
| Checks | How many checks passed out of the total; click for the list |
| Decisions | How many of the triage's decisions are answered |
| Comments | How many review threads are unresolved |
| Approvers | Initials of the people who approved |
| Conflict | Shown when the branch has a merge conflict |

A pull request that has never been triaged shows no tier.

## Finding what to review

- **Search** by title, or paste a GitHub pull request link to open it directly, even if it is not in your inbox.
- **Filters:** Author, Label, Reviews (Needs your review, Reviewed by you, No review yet, Approved, Changes requested), Assignee.
- **Sort:** Recently updated, Least recently updated, or Highest risk.
- **Group by:** No grouping, Your role, or Repos.
- **Repos:** tick repositories in the sidebar to show only theirs.

Grouping by **Your role** sorts each pull request into the first group that fits: My PRs, Need your review, Assigned to you, Reviewed by you, then Other pull requests (from repositories you added).

Your filters are remembered the next time you open Sift.

## Saved views

Set filters you use often, then **Save current filters** in the sidebar and give the view a name. Click a saved view to bring its filters back; delete one from its menu. **Everything** clears the filters.

## Adding a repository

**Add a repository** in the sidebar (written `owner/name`) puts every open pull request of that repository in your inbox, whether or not it involves you. Remove it again from its menu.

## Staying up to date

The inbox refreshes from GitHub every few minutes and whenever you come back to the window. The refresh button does it now. If GitHub cannot be reached, or your rate limit is used up, the inbox keeps showing the last list it had and says so; it tries again on its own.

## Automatic triage

When automatic triage is on (it is off by default), every refresh starts a triage for the pull requests that request your review and do not have one for their latest commit. Otherwise a triage starts when you open a pull request, or when you ask. See [triage runs](../triage-runs/product.md).

If the agent cannot run (not installed or not signed in), a notice at the top of the inbox says what to fix.
