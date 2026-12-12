# Comments and reviews

You can review a pull request completely in Sift. Everything you write goes to GitHub as you, so your team sees it on github.com as if you had written it there.

## What you can do

| Action | Where |
|---|---|
| Comment on a line, a range of lines (shift-click or drag), or a whole file | Files changed, or the walkthrough |
| Reply to a review thread | Overview, or on the thread's lines |
| Resolve or unresolve a thread | Overview, or on the thread's lines. On a team server: **Resolve on GitHub**, which opens the thread there |
| Comment on the pull request as a whole | The box at the end of the Overview |
| Mark a file as Viewed | Files changed |
| Submit a review: Comment, Approve or Request changes | **Review changes** in Files changed |

## Sending now, or with your review

When you comment on lines, choose:

- **Add single comment**: the comment appears on GitHub at once, on its own.
- **Add to review**: the comment waits in Sift, on its lines, with Edit and Delete, until you submit your review. Comments you add to the review wait in Sift, not on GitHub, so nobody sees them yet.

## Submitting a review

Open **Review changes**. It lists your pending comments, lets you write a summary, and asks for your verdict:

- **Comment**: feedback without approving.
- **Approve**: the changes can be merged.
- **Request changes**: feedback that must be addressed.

**Submit** sends the summary, the verdict and every pending comment to GitHub together. If it fails, nothing is sent and you can try again.

You cannot approve or request changes on your own pull request; GitHub does not allow it, so Sift offers only Comment there.

## When the pull request moves on

If someone pushes while you have pending comments:

- A comment whose lines are unchanged in the new version stays where it is and is sent with your review as usual.
- A comment whose lines changed is listed under **Comments on lines that changed**, with **Move** (pick a line of the current version and choose **Move here**) and **Discard**. You cannot submit the review until each one is moved or discarded.
- If the page shows an older commit than GitHub's latest, Sift asks you to look at the latest before submitting.

Nothing is ever sent to a line you did not see.

## A review started on github.com

GitHub allows one pending review per person on a pull request. If you started one on github.com and have not submitted it, Sift says so and links to it. Until you submit or discard it there, GitHub refuses your other comments and replies, so Sift does not offer them; you can still write comments for Sift's review, which wait in Sift.

## Nothing gets lost

Text you are typing is kept when the page refreshes, when a send fails, and when you reload the tab. When a write fails, the control goes back to how it was and shows the reason next to it.

## Reviewing an older triage

When you look at the diff of an older triaged commit, comment controls are turned off and say why: comments go on the current version only.
