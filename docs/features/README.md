# Sift documentation, by feature

Each folder here is one capability of Sift, documented twice:

- **`product.md`**: what the capability does, for the person using it. What they see, what they can do, and the flow from start to finish. No implementation details.
- **`technical.md`**: how the capability is built, at a high level. The parts involved, how data flows between them, and the decisions behind them, with links to the code.

`docs/architecture.md` holds the settled decisions, the trust boundaries, and the evidence behind them: exact flags, tested versions, measured times and costs, and every security finding. The technical pages describe each feature and point to the section that has the decision or the evidence. A walk-through of how a feature behaves belongs here, not in `architecture.md`.

## Features

Read them in this order the first time; it follows a reviewer's day.

| Folder | What it covers |
|---|---|
| [`overview/`](overview/) | What Sift is, the review flow end to end, and the system as a whole |
| [`running-sift/`](running-sift/) | Installing and starting Sift on your machine, the sample, settings and where data lives |
| [`inbox/`](inbox/) | The list of pull requests that involve you, with risk at a glance, filters, views and refresh |
| [`pull-request-page/`](pull-request-page/) | One pull request: header, Overview, Commits and Checks tabs, the merge summary and the conversation |
| [`risk-and-attention/`](risk-and-attention/) | The risk tier and its reasons, and the attention level of every file |
| [`decisions/`](decisions/) | Choices a pull request makes that a person should confirm, and how authors and reviewers answer them |
| [`files-changed/`](files-changed/) | The diff by file, with attention, focus ranges, decision markers and Viewed marks |
| [`walkthrough/`](walkthrough/) | The same diff regrouped into steps in reading order |
| [`comments-and-reviews/`](comments-and-reviews/) | Comments, replies, threads and reviews, written to GitHub as you |
| [`triage-runs/`](triage-runs/) | How a triage is produced: starting a run, the queue, the agent, checking and storing the result |
| [`team-server/`](team-server/) | `sift serve`: one Sift for a team, with GitHub sign-in, shared triage, and limits on spending |
| [`backup-and-restore/`](backup-and-restore/) | Copying Sift's database while it runs, putting it back, and updating |

## Words used throughout

| Word | Meaning |
|---|---|
| Triage | Sift's analysis of one pull request at one head commit: risk tier, attention per file, decisions, walkthrough |
| Triage run | One attempt to produce a triage |
| Head commit | The latest commit of the pull request's branch. A triage describes exactly one |
| Stale | A triage whose head commit is behind the pull request's current head |
| Attention level | Must read, Worth a look, or Skim/skip. Where attention is best spent, not a judgment that the code is correct |
| Provider | What runs the triage agent: a coding-agent tool on your machine, or a model Sift calls itself |

## Writing these pages

- A capability gets a folder when a person can point to it in the app or on the command line. Cross-cutting topics belong in `overview/`.
- `product.md` uses the labels the app shows, in the app's words. It never explains how something is built.
- `technical.md` stays at the level of parts and decisions. When it needs a flag, a number or a test result, it links to `docs/architecture.md` instead of copying it.
- When a change alters how a capability works, update both pages in the same pull request.
