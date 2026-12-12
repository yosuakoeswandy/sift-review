# Comments and reviews: technical

Sift writes to GitHub as the person, so a review done in Sift is a review on GitHub. Pending review comments are the one thing kept in Sift until submitted. The decisions are in `docs/architecture.md` section 11; this page has the mechanics.

## Parts

| Part | Where |
|---|---|
| Write routes | `apps/cli/src/api.ts`, `comments.ts` |
| Pending comments and their move across pushes | `apps/cli/src/comments-store.ts`, `comment-lines.ts` |
| GitHub calls | `packages/github` |
| Forms and review panel | `apps/web/src/components/pull-request/comment-form.tsx`, `comment.tsx`, `review-panel.tsx` |
| Writes with rollback, draft text kept | `apps/web/src/lib/review-writes.ts`, `lib/comments.ts` |

## What goes to GitHub, and how

| Write | API |
|---|---|
| Viewed mark on a file | GraphQL `markFileAsViewed`, `unmarkFileAsViewed` |
| Comment on lines or a file, sent at once | REST `POST /pulls/{n}/comments`, with the head commit the page showed |
| Reply | REST `POST /pulls/{n}/comments/{id}/replies` |
| Resolve, unresolve (local only) | GraphQL `resolveReviewThread`, `unresolveReviewThread` |
| Comment on the pull request | GraphQL `addComment` |
| Review with text, verdict and every pending comment | GraphQL `addPullRequestReview` with `event` and `threads`, in one request |

**Why REST for single comments and replies.** GraphQL's thread mutations put a comment into a pending review and start one if there is none. GitHub allows one pending review per person and pull request, so they would collide with a review started on github.com. REST posts them as standalone comments.

**Why one request for a review.** Sending the review and its comments together means a failure leaves nothing half-sent on GitHub.

**A pending review from github.com** is detected and left alone. While it exists GitHub refuses other reviews, line comments and replies from that person, so Sift disables them and links to it; comments for Sift's own review can still be written and wait in Sift.

## Pending comments

`draft_comments` holds each pending comment with the head commit and the diff lines it was written on. When the pull request moves:

- a comment whose lines are the same, at the same numbers, in the new diff is carried over;
- any other needs Move or Discard, and the server refuses to submit the review until none remain;
- a submit is refused when the page's head is older than GitHub's.

The invariant is that nothing is sent to a line the person did not see. For the same reason, comments are accepted only on the current diff, never on the triaged diff of an older commit.

Submitting a review stores the head commit as the person's last reviewed commit (`review_marks`).

## Permissions

Locally the token needs `repo` (or `public_repo`), or for a fine-grained token Pull requests read and write. On a server the GitHub App's permissions apply. Resolving a thread needs Contents write, which would also let the App push code; the App does not ask for it, so a shared Sift offers "Resolve on GitHub" instead. Refusals name the missing scope or App permission.

## Robustness

- Every write is refused when another website's page sends it.
- Writes are optimistic in the page and roll back with the reason when the server refuses.
- Form text lives outside the query cache and in the tab's session storage, so it survives refetches, failed sends and reloads.
- GitHub does not let an author approve or request changes on their own pull request; the panel offers only Comment there.
