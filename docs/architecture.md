# Sift architecture

How Sift works, and the product and technical decisions behind it.

## 1. What Sift is

A pull request review tool that sits beside GitHub. GitHub stays the system of record for code, comments, reviews and merges. Sift adds what GitHub lacks:

- a **risk tier** for the PR with the reasons behind it;
- an **attention level** for every changed file (Must read / Worth a look / Skim/skip);
- **decisions to confirm**: choices the PR makes that a person should agree with, anchored to diff lines;
- a **walkthrough**: the same diff cut into line ranges and arranged as steps in reading order.

A triage agent produces all of this as one JSON file per PR head commit (`sift-triage.json`, defined in `skills/sift-pr-triage/references/schema.md`). The Sift app runs the agent, validates and stores the JSON, and renders it together with live GitHub data.

Sift does not review for bugs and does not recommend approval.

## 2. Runs on your machine

**Sift runs on the reviewer's own machine.** One command starts a local server and opens the app in the browser. It uses the GitHub login and the coding-agent subscription that person already has.

That machine is a Mac. Sift is run and tested on macOS; its automated tests also run on Linux; it does not start on Windows.

**Server mode.** `sift serve` runs the same app as a server, configured only by its environment, in a container image (`Dockerfile`) that runs on Linux. It is still one person's Sift: the GitHub token and an Anthropic API key come from the environment, and there is no sign-in. Section 13 describes it.

This needs no GitHub App, no organization approval and no cloud account, and private code stays on the machine it is already on.

## 3. Decisions

| Topic | Decision | Reason |
|---|---|---|
| Form | A local tool: one process serving a web app on localhost. The same process runs as a server with `sift serve` | Testable today by one person; nothing to deploy or approve |
| Agent | The coding-agent command-line tool the person is already signed in to: Claude Code or GitHub Copilot CLI | Sift never handles model credentials; whatever subscription the person has just works |
| GitHub access | The person's own token, taken from the `gh` command-line tool | No GitHub App, no sign-in screen; GitHub enforces what they can see |
| Updates | Polling | Nothing on a laptop can receive webhooks |
| Storage | One SQLite file in the person's home directory | No database server |
| Stack | TypeScript end to end | One language; one schema shared by validator, API and UI |
| URLs | Mirror GitHub: `/{owner}/{repo}/pull/{number}` | A GitHub PR link works after swapping the host for localhost |

## 4. System overview

```
browser  ◀────▶  sift process on localhost  ◀────▶  SQLite file (~/.sift)
                 (API, web app, sync, queue)
                    │                 │
                    │                 └── starts the agent command-line tool
                    ▼                     (claude or copilot) in a clone
              GitHub API                  that Sift manages under ~/.sift
              with your token
```

Three parts:

1. **web**: React single-page app. Talks only to the local server.
2. **sift process**: one Node process started by the `sift` command. It serves the API and the built web app, keeps a PR snapshot in sync by polling, and runs triage jobs one at a time.
3. **agent**: an external command-line tool that Sift starts as a child process for each triage run.

## 5. Technology

| Layer | Choice |
|---|---|
| Monorepo | pnpm workspaces |
| Language | TypeScript, strict mode, Node 24 |
| Web | React, Vite, TanStack Router and TanStack Query, Tailwind CSS, shadcn/ui |
| Server | Hono on Node |
| Database | SQLite with Drizzle ORM and migrations |
| Jobs | A small in-process queue backed by a table |
| Validation | Zod |
| GitHub | Octokit (REST and GraphQL) |
| Agent | Child processes behind an `AgentProvider` interface |
| Tests | Vitest; Playwright for end-to-end once there is a UI |

Node runs the TypeScript source of `apps/cli` and `packages/*` directly, using Node 24's type stripping. Only the web app has a build step. Packages export their source files.

Layout:

```
apps/web            React app
apps/cli            the `sift` command: server, sync, triage queue
packages/schema     Zod schema and types for sift-triage.json
packages/diff       unified diff parser and line-range resolver
packages/validator  semantic checks of a triage against its diff, plus a CLI
packages/api-types  request and response types shared by web and server
packages/github     GitHub client: token lookup, queries, writes
packages/agent      AgentProvider interface; Claude Code and Copilot CLI providers
skills/             the triage skill
fixtures/           the made-up sample pull request
```

## 6. GitHub integration

- **Token:** from `gh auth token` for github.com, otherwise `GITHUB_TOKEN`. In this order, because a token left behind in the shell must not quietly show another account; the header says whose account it is and where the token comes from. Looked up again once a minute, so signing in, signing out or switching accounts needs no restart. Sift never stores it. The token's user is the Sift user.
- **Reads and writes** all go through that token, so they are attributed to the person and limited to what they can access.
- **Inbox:** open pull requests that involve the person (authored, review requested, assigned, reviewed by them), plus any repositories they add in settings. Sift keeps a snapshot in SQLite and refreshes it every 3 minutes (a setting) and when the window regains focus, at most once a minute. When GitHub fails, the last snapshot stays and the page says so; a rate limit is waited out.
- **PR detail:** read live from GitHub through the local server, with a short cache. The page asks again every half minute. GitHub refuses the diff of a large PR (over 300 files or 20,000 lines); Sift then builds it from the list of files and says what is missing.
- **URLs** mirror GitHub: `http://localhost:<port>/{owner}/{repo}/pull/{number}`, with the tab in the query string (`?tab=files`). A GitHub link to a page beneath a pull request opens the pull request. The inbox also accepts a pasted GitHub PR link. Opening a PR Sift has not seen syncs it.

## 7. Triage pipeline

### Lifecycle

1. **Trigger:** the person opens a PR that has no triage for its head commit, or asks for a run or a re-run. Automatic triage of every PR that requests their review is a setting (`triage.auto`, with a per-repository override in `repos.autoTriage`), off by default, because runs spend the person's subscription. Opening a page and an inbox refresh start no run for a merged or closed PR, for a head whose last run failed or was cancelled, in sample mode, or while the last check of the agent tool (at most ten minutes old) failed; asking always queues one. `triage_runs.trigger` records which (`asked`, `opened`, `automatic`).
2. **Queue:** a `triage_runs` row with status `queued`, run by one worker inside the Sift process (`apps/cli/src/triage/queue.ts`). One run at a time; the person's own (`asked`, `opened`) before automatic ones, then in the order queued, and asking for a head that waits automatically moves it up. A run for a newer head commit supersedes queued or running runs for older ones; a run whose head moved while it waited is superseded when it starts and the new head is queued. The person can cancel a run: it ends `failed` with `failure_kind` `cancelled`, and counts as a failure for the triggers above. When Sift exits it stops the running run (the agent's process group is killed) and marks it `interrupted`; at start, a row still `running` is marked `interrupted` and queued rows run. While a run is active the pages read its phase (waiting with the number of runs before it, preparing, analysing, checking, repairing, storing) from `GET /api/repos/…/pulls/:n/triage` every 1.5 s, which reads only Sift's database.
3. **Prepare:** Sift checks that the agent tool is installed, recent enough and signed in, and says so to the person if not. It keeps its own clone of each repository, bare and partial (no file contents until something reads them), at `~/.sift/repos/<owner>/<name>/.git`, and checks out the PR head in a worktree of the run. It never touches a checkout the person works in. Git runs over HTTPS with the person's token in each command's environment only. The diff of record is `git diff --find-renames <merge base> <head>` from the clone, where the merge base is taken with GitHub's base commit (so a merged PR still has its diff). Sift writes `pr.json` (in the shape of `gh pr view --json`), `pr.diff` and the owner guidance files as they are at the merge base into the run's `input` folder, and keeps its own copy of the diff where the agent cannot reach it. It also fetches the file contents the PR's own commits introduce, because the agent's git queries fetch nothing. The skill is copied to a folder that holds nothing else.

   A run's folder, `~/.sift/runs/<run id>`: `checkout` (the worktree, removed after the run), `input`, `out` (only `sift-triage.json` may be written), `skill` and `log` (event streams, prompt, validator output). The folders of the last ten runs are kept, the rest deleted.
4. **Run:** Sift starts a small MCP server for the run inside its own process (on the loopback address, with a secret made for the run) and the agent tool with the worktree as its working directory, a minimal environment (no tokens), an explicit model, and a prompt that says: follow the skill, the inputs are in the run's `input` folder, use the supplied owner guidance and not the checkout's, use Sift's tools in place of the skill's Python scripts, write `sift-triage.json` to `out`. The server has three tools: `validate` (Sift's validator on the output file against Sift's copy of the diff), `annotate` (the diff with line numbers, optionally for one path) and `git` (log, show, blame and a file at a commit, with fixed arguments). The server closes when the run ends.
5. **Validate and repair:** Sift validates the output with `validateTriage` against its own copy of the diff, and checks that `pr` names this pull request and head. On failure it resumes the same agent session with the problems and retries, at most 3 times. The agent runs the same validator itself while it works, so this loop is rarely needed. If the head moved while the run was prepared, the run is marked `superseded`.
6. **Ingest:** the JSON and the diff are stored in SQLite. Status becomes `succeeded` or `failed`. The worktree is removed.

What the inbox shows follows from run state: a run in progress shows "Analyzing"; a newer run in progress shows the last tier as provisional; a triage whose head commit is behind the PR's head shows as stale; a PR never triaged shows no tier.

### Agent providers

| Provider | Command | Uses |
|---|---|---|
| `claude` | Claude Code in non-interactive mode (`claude -p`) | The person's Claude login |
| `copilot` | GitHub Copilot CLI in programmatic mode (`copilot -p`) | The person's Copilot login |

The provider and the model are settings. Sift only starts a tool the person has installed and signed in to.

**Tested** with Claude Code 2.1.332 on macOS:

| Need | Claude Code |
|---|---|
| Restrict | `--restricted --strict-mcp-config --disable-slash-commands --permission-mode dontAsk`, `--tools Read,Grep,Glob,Write,Edit` (no shell), allow rules for the one output file and for each of Sift's tools by name (`mcp__sift__validate`, `mcp__sift__annotate`, `mcp__sift__git`), `--add-dir` for the run's folders, `blockReadsOutsideWorkingDirectories` and `blockWritesOutsideWorkingDirectories`, Sift's server in `--mcp-config` (type `http`, with the run's secret in a header), and a `PreToolUse` hook of type `http` to the same server, passed with `--settings`. The environment adds `CLAUDE_CODE_DISABLE_CLAUDE_MDS` and `CLAUDE_CODE_DISABLE_AUTO_MEMORY` |
| Model | `--model`, always passed: the restrictions also ignore the person's own model setting. Record the name the first event reports |
| Resume | `--session-id` first, `--resume` for repairs. A repair took 12 s |
| Usage | Cost estimate and tokens in the last event; share of the plan's windows in `rate_limit_event` |
| Failures | `claude auth status` for sign-in. Otherwise `is_error`, a message to show, and `resetsAt` at a usage limit. Runs end at once, they do not wait |
| Time and cost | Sample: about 95 s, $0.63 estimated with a shell; 109 s, $0.62 with Sift's tools. Through `sift triage`: 2 files 79 s $0.53 with a shell, 68 s $0.45 with Sift's tools; 9 files 160 s $1.02; 68 files 490 s $3.75 (the tool's estimates at list prices, not charges; `claude-opus-5-5`; none needed a repair) |

What was checked against the real tool, and what follows from it:

| Finding | Consequence |
|---|---|
| Claude Code's sandbox covers Bash and the commands it starts, not the built-in file tools: with a sandbox `denyRead` on a folder, `Read` and `Grep` still read a file in it, while `cat` of the same file was refused | No sandbox: with no shell it would protect nothing. The protection is the same on every platform |
| `--safe-mode` turns off the MCP servers given with `--mcp-config` and every hook, including those passed with `--settings` | Not passed. `--restricted` already leaves out the checkout's `CLAUDE.md`, skills, agents and settings files (checked with a `CLAUDE.md`, a skill, an agent and a hook placed in the working directory); `--disable-slash-commands` and the two variables above leave out the person's own skills, instruction files and memory |
| `--tools` with built-in names still offers the tools of the servers in `--mcp-config` | Sift's tools need no entry in `--tools` |
| In `dontAsk` mode an allow rule `mcp__<server>__<tool>` lets that tool run, and a tool of the same server without a rule is refused | Each tool is allowed by name |
| Hooks run under `--restricted` (without `--safe-mode`), an `http` hook can carry headers, and its `deny` stops the call | The hook is added |
| `--restricted` resolves symbolic links: `Read`, `Grep` and `Glob` through a link out of the working folders are refused | The hook checks the same again, with Sift's own list of folders |
| An MCP answer of more than about 25,000 tokens is saved to a file under `~/.claude/projects` and the agent reads that file | Sift's tools answer in pages of at most 40,000 characters, and the hook refuses reads outside the run's folders |

Risk: Claude Code's documentation says `--bare`, which never uses the subscription login, will become the default for `-p`. Check at each upgrade, with the findings above.

**Not tested:** the Copilot provider, which is written from documentation and still gets Sift's validate and annotate as two commands.

**What pays for the model.** A provider has a credential: the person's own login to the tool (`sift`), or an API key of the deployment (`sift serve`, section 13). The Claude Code provider with a key starts the tool with `ANTHROPIC_BASE_URL` pointing at a key proxy inside Sift and a secret made for the round as `ANTHROPIC_API_KEY`; nothing else changes, no flag included. `claude auth status` reports any key as signed in, so with a key Sift checks it with a request to the API that costs nothing (`GET /v1/models`). The tool is started from one place in the provider.

### Limits

- 20 minutes per run by default, then the run is stopped and marked failed.
- One run at a time.
- No automatic runs unless the person turns them on.

### Security

The agent runs on the person's machine with their rights, and PR content is untrusted input to it. A hostile or careless PR can try to steer the agent.

- The agent has no shell. Three layers keep it to the run's folders, and none of them depends on the operating system:
  1. **Claude Code's tool list and permission rules.** The only built-in tools are Read, Grep, Glob, Write and Edit; Write and Edit are allowed for `sift-triage.json` alone; the file tools are confined to the worktree and the run's `input`, `out` and `skill` folders; the only other tools are Sift's three, allowed by name; no other MCP server, no instruction file, skill or setting of the checkout's or the person's.
  2. **Sift's checks in its own tools.** None takes a command. Every path argument is resolved to its real path and refused when it leaves the worktree, starts with `-` or `:`, or leads out through a symbolic link; a commit must be `head`, `base` or a commit id. Git runs with fixed arguments, without the person's configuration, with every transport and lazy fetching off, so nothing reaches the network. `validate` reads only the output file, and not through a link.
  3. **A hook.** Before each call of a file tool, Claude Code asks Sift's server; Sift resolves the real path of every path the call names and denies anything outside the run's folders, and any write but `sift-triage.json`. If the hook could not be reached, the first two layers would still apply.

  None of this is an operating-system sandbox: the checks are made by Claude Code and by Sift, inside their own processes, before a file is opened. 21 attempts to get around them were tried against Claude Code in a prepared run, and all were refused.
- Owner guidance (`CLAUDE.md`, `REVIEW.md`, `.sift/review.md`, `CODEOWNERS`) is given to the agent as it is at the merge base, so the author of the pull request cannot change it for their own triage.
- What this does not stop: anything in the checkout reaches the model, and text in the PR can still steer what the agent writes. Claude Code keeps session transcripts, with the code it read, under `~/.claude/projects`.
- It works in Sift's own clone, never in a checkout the person uses.
- Sift validates the output strictly, enforces length limits, and the UI renders every string as plain text.
- Nothing in Sift acts automatically on a triage result. A manipulated triage can mislead a reviewer but cannot approve or merge.
- Running the agent inside a container or an operating-system sandbox would be stronger; Sift does not do that.

## 8. The triage contract and the diff library

- `skills/sift-pr-triage/references/schema.md` defines `sift-triage.json` version 1.
- `packages/schema` expresses it as a Zod schema; unknown fields are rejected.
- `packages/diff` parses a unified diff into files, hunks and lines, and resolves a `(path, side, startLine, endLine)` range to concrete diff lines. It implements the rule that removed lines travel with the new-side line that follows them. The validator and the UI both use this one function, so they cannot disagree about where an anchor or slice lands.
- `packages/validator` ports every check in `skills/sift-pr-triage/scripts/validate_triage.py` and ships a CLI. Sift uses it in the repair loop and on ingest.
- **Sift stores the diff each triage was validated against** and the UI renders that stored diff. Line numbers in the JSON are only meaningful against that exact diff.

## 9. Data model

One SQLite file. Rows that belong to a person carry their GitHub login.

| Table | Holds |
|---|---|
| `repos` | Repositories Sift has seen, with settings and the path of the managed clone |
| `pull_requests` | Snapshot for the inbox: title, author, state, draft, head and base, labels, check summary, review summary, unresolved thread count, mergeable state, requested reviewers, updated time |
| `triage_runs` | One row per attempt: PR, head commit, status, timings, provider, model, skill version, usage, error |
| `triages` | The accepted JSON per PR head commit, with tier, headline and counts copied out for the inbox |
| `inbox_entries` | Which pull requests are in a person's inbox, and why, as of the last refresh |
| `diffs` | The stored diff per PR head commit |
| `decision_responses` | Per decision of one triage: role (author or reviewer), answer, the triage and the head commit it was given for, linked GitHub thread if any |
| `review_marks` | Per PR: last reviewed commit, viewed walkthrough steps and the triage they belong to |
| `draft_comments` | Pending review comments not yet submitted to GitHub, with the head commit and the diff lines each was written on |
| `saved_views`, `prefs` | Inbox filters and settings |

## 10. Web app

### Inbox

Each row: title, risk tier pill that opens the headline and the triaged commit, GitHub labels, repo and number, author, updated time, checks passed out of total with a popover, decisions answered out of total, unresolved comment count, approvers (initials, not pictures: the page makes no request to any host but the local server), merge conflict signal. Around the list: saved views, repo checkboxes, search, filters (author, label, reviews, assignee, sort), group by (none, your role, repo), and filters remembered between sessions.

"Your role" groups into Need your review (a review is requested from you or your team), My PRs, Assigned to you, Reviewed by you, and Other pull requests (of added repositories). A pull request is in the first of these that fits, with My PRs before Need your review.

### PR detail

- **Header:** title, state, tier pill with popover (headline, reasons, sensitive areas, triaged commit, staleness line), labels, branch line, tabs (Overview, Commits, Checks, Files changed) with the lines changed.
- **Overview:** a notice when triage is stale, running or failed; merge summary with Checks, Comments, Approvals and Decisions cells, which states what GitHub reports and never "ready to merge", because branch rules are not in the data; description; Decisions section with one card per decision (kind, impact, source, anchors that expand in place, Author and Reviewer responses); comments and review threads together, oldest first, with Reply and Resolve, and a box for a comment on the pull request; sidebar (reviewers, assignees, labels, participants).
- **Files changed, by file:** folder tree, attention highlight on file names, attention bar, "Collapse skim/skip", unified and split layouts, comments on a line or a range of lines (shift-click or drag) and on a file from its header, sent at once or added to the review, pending comments in place with Edit and Delete, decision markers and cards on their lines with previous and next, Viewed checkboxes, the Review changes panel (pending comments, those whose lines changed, the review's text, the verdict, Submit). Files are in the order of the diff; the tree has folders first. A decision marker is beside the lines an anchor names; the focus band also covers the removed lines that travel with a range. Files start open, except deleted files, files with more than 400 changed lines and files ticked as viewed. Ticking Viewed closes the file and unticking opens it. When the triage is stale, the current diff is shown without any of this, and a link leads to the triaged diff with it and without review threads.
- **Files changed, walkthrough:** shown when the address says `view=walkthrough` and there is a walkthrough; file order is the default. Outline of flows and steps; a line saying that every changed line is placed, or which are not; each step shows its slices with attention, repeat labels, test labels and the step it comes from; supporting changes folded; decision cards in the narrowest slice of a step containing their anchor; Viewed per step (ticking closes the step and moves to the next one not yet viewed; viewed steps start closed); every slice links to its file in file order. Threads on lines that no slice shows are at the end. With more than 1500 lines in slices that would start open, slices start closed.

State: TanStack Query for server data; the URL holds tab, view mode (`view`), layout (`layout=split`) and the choice of the triaged diff (`diff=triaged`), and its fragment a place in Files changed (`#R55:src/orders/totals.ts` for a line of the new file, `#L…` of the old one, `#file:…` for a file, `#step:…` for a walkthrough step). Links to a place lead to file order, except those of decision anchors, which keep the view; review state is saved in SQLite.

## 11. What Sift writes, and where

Sift writes to GitHub as the person, so that a review done in Sift is a review on GitHub:

| Write | How |
|---|---|
| A file's Viewed mark | GraphQL `markFileAsViewed` and `unmarkFileAsViewed`. Sift keeps no copy: the page shows what GitHub says after each read, and GitHub clears a mark when the file changes in a later push |
| A comment on lines, or on a file, sent at once | REST `POST /pulls/{n}/comments`, with the head commit the page showed |
| A reply in a thread | REST `POST /pulls/{n}/comments/{id}/replies`, to the thread's first comment |
| Resolving and unresolving a thread | GraphQL `resolveReviewThread` and `unresolveReviewThread` |
| A comment on the pull request as a whole | GraphQL `addComment` |
| A review, with its text, its verdict (Comment, Approve, Request changes) and every pending comment | GraphQL `addPullRequestReview` with `event` and `threads`, in one request, so a failure leaves nothing half-sent on GitHub |

New comments and replies go over REST because GraphQL's `addPullRequestReviewThread` and `addPullRequestReviewThreadReply` put them in a pending review, and start one when there is none. GitHub allows one pending review per person and pull request. When the person has one, started on github.com, Sift says so and links to it, and does not touch it: GitHub then refuses every other review, comment on lines and reply from them, so Sift offers none of these, while comments for Sift's own review can still be written and wait in Sift.

The token needs the `repo` scope (`public_repo` for public repositories) or, for a fine-grained token, Pull requests: read and write.

- **Pending comments stay in Sift** (`draft_comments`) until the review is submitted. Each keeps the head commit and the diff lines it was written on. When the pull request moves on, a pending comment whose lines are the same at the same numbers in the new diff is sent; any other is shown with Move and Discard, and the review cannot be submitted until each is moved to a line of the current diff or discarded. A review is also refused when the page that submits it shows an older head than GitHub's. Nothing is sent to a line the person did not see.
- **Comments go on the current diff only.** On the diff of an older triaged commit the controls are disabled and say why.
- **Discuss** on a decision opens a thread on its primary anchor (the first), with the decision's title quoted, and stores a `discuss` answer with the thread's id. It needs a triage of the current head. Withdrawing the answer leaves the thread on GitHub.
- **Submitting a review** stores the head commit as the person's last reviewed commit. GitHub does not let anyone approve, or request changes on, their own pull request; Sift offers only Comment there.
- **What is typed survives** a refresh of the page's data, a failed send and a reload of the tab: forms and their text are kept outside the page's data and in the tab's session storage.

What else a person does in Sift (decision responses, viewed walkthrough steps, the last reviewed commit, saved views) stays in their own Sift.

- **Who answers what.** The author of the pull request confirms decisions found in the code as intended; a decision stated in the description needs no answer from them. Anyone else agrees with a decision. The server checks this, not only the page.
- **Answers and viewed steps belong to one triage.** A new triage, of a new head or of the same one, starts with none; the old rows stay in the database.
- **Every write** is refused when a page of another website sends it. A write that fails puts the control back as it was, with the reason next to it.

**A consequence of running locally:** each person's Sift holds only their own answers, and each person runs their own triage. Two reviewers do not see each other's answers and may get slightly different triages of the same PR.

## 12. Running

- **Locally:** clone the repository, then `pnpm install`, `pnpm build` and `pnpm sift`. It starts the server on port 7438 of localhost and opens the browser. Requirements on the machine: macOS, Node 24, pnpm, git, the `gh` tool signed in, and one agent tool signed in.
- **Without signing in to anything:** `pnpm sift --sample` serves the sample pull request in several states from a stand-in for GitHub, with a temporary data directory.
- Settings live in `~/.sift/config.json`; data in `~/.sift/sift.db`; clones in `~/.sift/repos`. The `--data-dir` flag or the `SIFT_DATA_DIR` environment variable moves all three somewhere else.
- The server listens on the loopback address only and refuses requests whose `Host` header is not localhost. Requests that change something are refused when a page of another website sent them. Every response carries a Content-Security-Policy that lets a page load scripts, images, fonts and data from Sift only, and no frames.

## 13. Server mode

`sift serve` starts the server without opening a browser and without reading or writing `config.json`. Every setting comes from the environment and becomes the same settings object the file gives; `sift serve --help` lists the variables (`SIFT_DATA_DIR`, `SIFT_PORT`, `SIFT_LISTEN_ADDRESS`, `SIFT_CONTAINER`, `SIFT_PUBLIC_URL`, `SIFT_AGENT_PROVIDER`, `SIFT_AGENT_MODEL`, `SIFT_TRIAGE_AUTO`, `SIFT_TRIAGE_TIMEOUT_MINUTES`, `SIFT_SYNC_INTERVAL_MINUTES`, `GITHUB_TOKEN`, `ANTHROPIC_API_KEY`). A missing or wrong variable stops the start with one sentence that names it. `sift serve --sample` serves the sample without a token or a key.

| Topic | Server mode |
|---|---|
| Who the person is | Whoever `GITHUB_TOKEN` belongs to. `gh` is never asked |
| What pays for runs | The deployment's Anthropic API key, behind the key proxy. Only Claude Code: the Copilot CLI would run on one person's own login, so `copilot` is refused |
| Addresses | Listens on `SIFT_LISTEN_ADDRESS`: a loopback address, or every address (`0.0.0.0`, `::`) only when `SIFT_CONTAINER=1`, which the image sets; a machine's own network address is refused. Listening on every address logs a warning to publish the port on the host's loopback address. The `Host` check and the check of requests from other websites accept localhost and the host of `SIFT_PUBLIC_URL` |
| Settings page | Names the variables instead of the file, says the key pays, never shows it |
| Logs | One JSON line per event on standard output: start and stop, the key and token checks, inbox refreshes, each run's queueing, phases and end with its tokens and cost estimate, failed requests. No code, token or key |

**No sign-in, so no public address.** Whoever can open the page acts with `GITHUB_TOKEN`. `sift serve` refuses to start when `SIFT_PUBLIC_URL` is not a loopback address. That keeps the app from being configured for a public address, but the `Host` check does not keep out a client that can reach the port, since any client can send `Host: localhost`. What does is where the port is published: the container's port is published on the host's loopback address and reached from elsewhere through an SSH tunnel.

**The key proxy.** The key is in Sift's environment only. For each round of the agent Sift starts a small HTTP server on the loopback address that accepts only a random secret made for the round, forwards each request to `api.anthropic.com` with the real key and every `anthropic-*` header untouched, streams the answer without buffering it, answers Claude Code's connection check (`HEAD /api/hello`), and closes when the round ends. It asks for uncompressed answers so it can read the API's own token counts as they pass; they are stored with the run (`usage.raw.api`). An answer of 401, 402 or 403 (or a low balance) ends the run with a sentence about the key rather than about signing in; a 429 that ends a round reads as a limit that passes, like a subscription's usage limit, and does not mark the key as failed. A key in the agent tool's own environment could be read from that process by anything the tool runs; the run secret is worth nothing once the round ends.

**The image.** A build stage builds the web app and installs the command's production dependencies; the run stage has Node 24, git, tini and Claude Code at the pinned version whose flags were tested (2.1.332). It runs as the image's `node` user, keeps all data in the `/data` volume, has a health check on `/api/health`, and passes `SIGTERM` to Sift, which stops a running run and marks it interrupted, as Ctrl+C does. The data directory must be a disk that behaves like a local one (a Docker volume; not a network file share, where SQLite's locking fails, and not a folder of a Mac shared into Docker Desktop).

Claude Code keeps its session transcripts, with the code it read, under the home folder of the container's user, outside `/data`; they go when the container is removed.

