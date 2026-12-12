# Inbox: technical

The inbox is a snapshot in SQLite of the pull requests that involve a person, refreshed from GitHub by polling. Decisions: `docs/architecture.md` sections 6 and 10.

## Parts

| Part | Where |
|---|---|
| Sync and read | `apps/cli/src/inbox.ts` (`Inbox`), storing through `pull-request-store.ts` |
| GitHub queries | `packages/github` (search and pull request snapshots) |
| Triage state per row | `apps/cli/src/triage-read.ts` (`triageState`, `decisionProgress`) |
| Page | `apps/web/src/routes/inbox.tsx`, `components/inbox/`, `components/signals.tsx` |
| Filters, sorting, grouping | `apps/web/src/lib/inbox-filters.ts`, `pr-search.ts` |

## Data

| Table | Holds |
|---|---|
| `pull_requests` | The snapshot of each pull request: title, author, state, draft, head and base, labels, check summary, review summary, unresolved thread count, mergeable state, requested reviewers, updated time |
| `inbox_entries` | Which pull requests are in a person's inbox, and why (their role), as of their last refresh |
| `tracked_repos` | Repositories a person added |
| `saved_views`, `prefs` | Saved filters and personal preferences, including when the inbox was last refreshed |

Every row that belongs to a person carries their GitHub login, so the same tables serve one person locally and many on a server.

## Why polling and a snapshot

Nothing on a laptop can receive GitHub webhooks, so Sift polls. Reading every pull request live on each page load would be slow and would spend the person's GitHub rate limit, which their other tools share. So the inbox reads only SQLite, and a refresh replaces the snapshot:

- In the background every `sync.intervalMinutes` (3 by default), and when the window regains focus.
- A refresh sooner than a minute after the last automatic one, or ten seconds after the last asked-for one, is answered from the snapshot.
- When GitHub fails, the last snapshot stays and the response carries the problem, shown on the page. A rate limit is waited out until its reset time.
- On a server, background refreshes run only for people who used Sift in the last 30 minutes, each with their own token.

## Triage state on a row

The row's tier, its "Analyzing" and "Triage failed" states, and the stale and provisional styles all follow from the database, without asking GitHub:

- A run in progress for the pull request shows "Analyzing", or, when an earlier triage exists, its tier as provisional.
- A triage whose head commit is behind the snapshot's head shows as from an older commit.
- Decisions answered come from `decision_responses` for the triage of the current head.

## Automatic triage

After a refresh, when `triage.auto` is on (with a per-repository override), the inbox asks the queue to triage the pull requests that request the person's review and have no triage for their head. The queue decides whether to start one; see [triage runs](../triage-runs/technical.md). Locally, automatic triage is off by default because each run spends the person's subscription.

## Client state

The current filters are saved to the server shortly after each change, so the next session starts with them; saved views are stored there too. The client filters, sorts and groups the rows it already has. TanStack Query holds the server data and refetches on focus.
