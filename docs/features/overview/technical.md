# Sift: system overview

How the parts of Sift fit together, and the decisions every feature builds on. `docs/architecture.md` has the detail.

## The parts

```
browser ◀──▶ sift process (Node) ◀──▶ SQLite file in the data directory
             API, web app, inbox sync,
             triage queue
                │                │
                ▼                ▼
           GitHub API       triage agent: an agent tool started as a
           with the         child process, or a model Sift calls itself,
           person's token   working in Sift's own clone of the repository
```

1. **The web app** (`apps/web`): a React single-page app. It talks only to its own Sift server, never to GitHub or any other host.
2. **The sift process** (`apps/cli`): one Node process. It serves the API and the built web app, refreshes inboxes from GitHub, reads pull requests live, writes to GitHub as the person, and runs triage jobs one at a time.
3. **The triage agent**: produces one `sift-triage.json` per pull request head commit, following the triage skill in `skills/sift-pr-triage/`. What runs it is a *provider*; see [triage runs](../triage-runs/technical.md).

The same process runs in two modes: `sift` on a person's machine, and `sift serve` as a server for a team ([team server](../team-server/technical.md)).

## Settled decisions

| Topic | Decision | Why |
|---|---|---|
| Relationship to GitHub | GitHub stays the system of record. Sift reads it live and writes reviews, comments and Viewed marks back to it | Nobody has to move their review to a new tool; a review done in Sift is a review on GitHub |
| Form | A local tool: one process serving a web app on localhost; the same process as a server with `sift serve` | One person can use it today with nothing to deploy or approve |
| Identity | The person's own GitHub token, from `gh` locally or from signing in on a server | GitHub decides what each person sees, and what they write is theirs |
| Agent | Locally, the coding-agent tool the person already has. On a server, no agent tool: the model can only call Sift's own functions | No model credentials to manage locally; nothing on a shared server that a hostile pull request could use as a shell |
| Updates | Polling GitHub | A laptop cannot receive webhooks |
| Storage | One SQLite file | No database server to run |
| Language | TypeScript end to end, run by Node without a build step (except the web app) | One schema shared by validator, server and UI |
| URLs | Mirror GitHub: `/{owner}/{repo}/pull/{number}` | A GitHub link works after swapping the host |
| Output | Strings from the triage are plain text, never HTML or Markdown | Pull request content steers the agent; the UI must not let it inject markup |

## The triage contract

The triage JSON is the boundary between the agent and the app. Its source of truth is `skills/sift-pr-triage/references/schema.md`; everything else follows it:

- `packages/schema`: the same contract as a Zod schema with types and length limits. Unknown fields are rejected.
- `packages/diff`: parses a unified diff and resolves a line range to concrete diff lines (`resolveRange`, `linesInRange`). Both the validator and the UI place anchors, focus ranges and slices through it, so they cannot disagree about where something lands.
- `packages/validator`: every semantic check of a triage against its diff, ported from the skill's Python validator, which stays the reference.

Sift stores the diff each triage was validated against, and renders that diff with it. Line numbers in a triage mean nothing against any other diff.

## Code layout

| Path | Role |
|---|---|
| `apps/web` | React app: Vite, TanStack Router and Query, Tailwind, shadcn/ui |
| `apps/cli` | The `sift` command: settings, SQLite (Drizzle), Hono server, inbox sync, triage queue, sign-in |
| `packages/schema` | The triage contract as Zod |
| `packages/diff` | Diff parser and line-range resolver |
| `packages/validator` | `validateTriage` and its command-line tools |
| `packages/github` | The GitHub client; nothing else talks to GitHub |
| `packages/agent` | The `AgentProvider` interface and its providers |
| `packages/api-types` | Request and response types shared by web and server |
| `skills/sift-pr-triage` | The triage skill the agent follows |

## Data model at a glance

One SQLite file holds pull request snapshots for the inbox, triage runs and accepted triages, the stored diffs, each person's answers, review marks, pending comments, saved views and preferences, and on a server, sign-in sessions. Rows that belong to a person carry their GitHub login. Each feature's technical page names the tables it uses; `docs/architecture.md` section 9 lists them all.
