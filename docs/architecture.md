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

Locally this needs no GitHub App, no organization approval and no cloud account, and private code stays on the machine it is already on.

**Server mode.** `sift serve` runs the same app as a server that a team signs in to, configured only by its environment, in a container image (`Dockerfile`) that runs on Linux. Each person signs in through Sift's GitHub App and acts with their own token; runs are paid for by the deployment's Anthropic API key, or by the Copilot of each repository's organization, within limits for a day. No agent tool is given the run: the model can call only Sift's own functions. Section 13 describes it, and `docs/deploy.md` says how to deploy it.

## 3. Decisions

| Topic | Decision | Reason |
|---|---|---|
| Form | A local tool: one process serving a web app on localhost. The same process runs as a server with `sift serve` | Testable today by one person; nothing to deploy or approve |
| Agent | The coding-agent command-line tool the person is already signed in to: Claude Code or GitHub Copilot CLI. Or no tool: Sift calls the Anthropic API itself, with an API key (`claude-api`), or Copilot through GitHub's SDK with Sift's functions as the only tools (`copilot-sdk`) | With a tool, Sift never handles model credentials and whatever subscription the person has just works. Without one, the model can do only what Sift's own functions do |
| GitHub access | The person's own token: locally from the `gh` command-line tool; on a server, from signing in through Sift's GitHub App | GitHub enforces what each person can see, and what they write is theirs |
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
3. **agent**: an external command-line tool that Sift starts as a child process for each triage run. With the `claude-api` provider there is no such process: the agent is a loop inside the Sift process that calls the model's API. With `copilot-sdk` the child process is GitHub's Copilot runtime, set to offer its model only Sift's functions (section 7).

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
| Agent | Child processes behind an `AgentProvider` interface; for `claude-api`, the Anthropic SDK (`@anthropic-ai/sdk`) and its tool runner, in process; for `copilot-sdk`, the Copilot SDK (`@microsoft/copilot-sdk`, pinned), which starts GitHub's Copilot runtime as a child process |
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
packages/agent      AgentProvider interface; Claude Code, Copilot CLI, Claude API and Copilot SDK providers
skills/             the triage skill
fixtures/           the made-up sample pull request
```

## 6. GitHub integration

- **Token:** from `gh auth token` for github.com, otherwise `GITHUB_TOKEN`. In this order, because a token left behind in the shell must not quietly show another account; the header says whose account it is and where the token comes from. Looked up again once a minute, so signing in, signing out or switching accounts needs no restart. Sift never stores it. The token's user is the Sift user. On a server, each person's token comes from signing in (section 13).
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

   With the `claude-api` provider this step starts nothing: no MCP server, no agent tool. Sift hands the provider its tools as functions and the provider calls the model's API; "Without an agent tool" below describes it.
5. **Validate and repair:** Sift validates the output with `validateTriage` against its own copy of the diff, and checks that `pr` names this pull request and head. On failure it resumes the same agent session with the problems and retries, at most 3 times. The agent runs the same validator itself while it works, so this loop is rarely needed. If the head moved while the run was prepared, the run is marked `superseded`.
6. **Ingest:** the JSON and the diff are stored in SQLite. Status becomes `succeeded` or `failed`. The worktree is removed.

What the inbox shows follows from run state: a run in progress shows "Analyzing"; a newer run in progress shows the last tier as provisional; a triage whose head commit is behind the PR's head shows as stale; a PR never triaged shows no tier.

### Agent providers

| Provider | Command | Uses |
|---|---|---|
| `claude` | Claude Code in non-interactive mode (`claude -p`) | The person's Claude login |
| `copilot` | GitHub Copilot CLI in programmatic mode (`copilot -p`) | The person's Copilot login |
| `claude-api` | None: Sift calls the Anthropic API itself | An Anthropic API key in Sift's environment (`ANTHROPIC_API_KEY`) |
| `copilot-sdk` | GitHub's Copilot runtime, through the Copilot SDK, with Sift's functions as the model's only tools | Locally a token of the person's in `COPILOT_GITHUB_TOKEN`; on a server, an installation token of Sift's App per run, billed to the repository's organization |

The provider and the model are settings. Sift only starts a tool the person has installed and signed in to. Locally `claude` is the default, and the others are chosen with `agent.provider` or `--provider`. `sift serve` offers `claude-api`, its default, and `copilot-sdk` (section 13): with either, the model can call only Sift's functions.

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

**Not tested:** the Copilot CLI provider, which is written from documentation and still gets Sift's validate and annotate as two commands.

### Without an agent tool

The `claude-api` provider (`packages/agent/src/claude-api.ts`) is a loop over the Anthropic API inside the Sift process, run by the tool runner of the Anthropic SDK. No program is started. The model has no shell and no file tools: all it can do is ask for one of nine functions, and Sift's own code is what runs (`apps/cli/src/triage/function-tools.ts`, `agent-tools.ts`).

| Function | What it does |
|---|---|
| `input` | Reads a file Sift prepared for the run: `pr.json`, `pr.diff`, the owner guidance, the skill's files |
| `annotate` | The diff with the line numbers the validator checks, as for Claude Code |
| `list` | The entries of a folder of the repository at the head commit, or every file under it that matches a glob |
| `search` | `git grep` in the head commit: an extended regular expression or plain text, in all of it or in one folder or file |
| `read` | A file at the head commit with its line numbers, whole or by line range |
| `git` | Log, show, blame and a file at a commit, as for Claude Code |
| `submit` | Takes the whole triage as JSON. Sift writes it to `out/sift-triage.json`, validates it against its own copy of the diff and answers with the verdict |
| `revise` | Changes parts of the submitted triage, each named by a JSON Pointer (replace, add, remove), and answers as `submit` does. When one change cannot be applied, none is |
| `validate` | The verdict on the stored triage again |

- **The repository is read from git's objects at the head commit,** never by opening a file of the checkout: `list` is `git ls-tree`, `read` is `git show <head>:<path>`, `search` is `git grep <head>`. A symbolic link that a pull request adds is a name in a listing and one line of text; nothing follows it, not even a link that stays inside the repository. A file that is in the checkout's folder but not in the commit, such as the worktree's own `.git`, cannot be read. Every path argument still passes the checks of layer 2 below first. The worktree is checked out as for the other providers: git's queries run in it, and the path checks resolve against it.
- **No argument can hold up Sift.** A search runs in a git process that is stopped after ten seconds or four megabytes of matches, and says so to the model. The glob of `list` is matched in time bounded by the pattern's length times the path's. Every answer comes in pages of at most 40,000 characters.
- **The result is handed over, not written.** The model has nothing to write with. `submit` and `revise` are the only functions that change anything, and what they change is the one output file, which Sift writes anew each time.
- **What the model is told.** The system prompt holds the skill's `SKILL.md` and `references/schema.md` in full, then what this run changes: there is no shell, which function replaces which of the skill's commands, and which owner guidance was supplied. The first message names the pull request and its head commit. No path of the machine is in any of it. The skill's own text is unchanged.
- **Requests.** Streamed, with at most 64,000 output tokens an answer, adaptive thinking and the model's default effort (medium on Claude Haiku 5.5 and Claude Opus 5.5, which is also what Claude Code asks for). Tool inputs stream as they are written, so the API validates nothing about them: every function checks its own arguments. The whole conversation goes with each request; the API keeps none of it. The system prompt has a cache breakpoint of its own and the conversation an automatic one, so each request reads everything before the last turn from the cache.
- **A second prompt continues the conversation,** which is how a repair works. The conversation lives in memory for the run and is written, answer by answer and tool result by tool result, to `round-<n>.jsonl` in the run's `log`.
- **A long conversation.** Once a request and its answer pass 500,000 tokens, half the context window, the provider asks the API to summarize the conversation (compaction on demand), telling it to keep the findings per file, the decisions and every line number. The summary takes the conversation's place; the system prompt, with the method, stays. When no summary comes back the run goes on as it is and does not ask again.
- **Cost.** No tool prints an estimate, so Sift computes one: the tokens the API reports for every request, a summary's included, at the list prices in `packages/agent/src/prices.ts`, by kind of token. Claude Haiku 5.5 has higher prices for a request whose prompt is over 100,000 tokens, and each request is priced by its own length. A model that has no entry in the price table is refused before any request, so that no run goes uncounted toward a day's limit. A run that fails or is stopped reports what its finished requests cost.
- **Failures.** The API's errors become the same kinds the other providers report: 401, 402 and 403 are the key's (`api-key`); 429 is a limit that passes (`usage-limit`), with the time from `retry-after` or from the exhausted limit's reset header, except the organization's spend limit, which is the key's; 404 is `unknown-model`. A refusal by the model's safety filters, an answer cut off at the output limit and an outgrown context window end the run with a sentence, and the tools of such an answer are not run. A dropped connection, or a tool input that cannot be read, is asked for again twice.

What a run of this provider touches:

| | What | Decided by |
|---|---|---|
| Disk, read | Git's objects of the run's clone, through `git ls-tree`, `show`, `grep`, `log` and `blame` started by Sift with fixed arguments in the worktree; the run's `input` and `skill` folders | The path checks and the commit check of each function; git with every transport, lazy fetching and the person's configuration off |
| Disk, written | `out/sift-triage.json`; the run's `log` | `submit` and `revise`; the provider |
| Environment | Nothing reaches the model or a tool. Git gets the few names every git command of Sift's gets, without a token | `gitEnv` |
| Network | HTTPS from the Sift process to `api.anthropic.com`, with the key. Nothing else: no function takes an address, and git cannot fetch | The SDK client, built with the key and the address given explicitly |
| Processes | `git`, for the length of one query | The functions above |

**Tested** against the API with `claude-haiku-5-5` and `claude-opus-5-5`, on macOS and in the container image, beside Claude Code 2.1.332 on the same head commits and the same models. Every run of either was accepted by the validator without a repair round.

| Pull request | Model | `claude-api` | Claude Code |
|---|---|---|---|
| 2 files | Claude Haiku 5.5 | 44 s, 6 requests, $0.009 | 41 s, $0.014 |
| 6 files, +358 −68 | Claude Haiku 5.5 | 100 s, 8 requests, $0.019 | 74 s, $0.022 |
| 9 files | Claude Haiku 5.5 | 91 s, 7 requests, $0.020 | 56 s, $0.019 |
| 57 files, +4002 −402 | Claude Haiku 5.5 | 208 s, 13 requests, $0.25 | 176 s, $0.29 |
| 6 files, +358 −68 | Claude Opus 5.5 | 152 s, 7 requests, $0.54; walkthrough of 5 steps | 155 s, $0.90; walkthrough of 7 steps |
| 57 files, +4002 −402 | Claude Opus 5.5 | 564 s, 10 requests, $2.34; walkthrough of 16 steps | 633 s, $3.38; walkthrough of 17 steps |

Times are the agent's, without preparing the run. Costs are list prices: computed by Sift for `claude-api`, and Claude Code's own estimates. What was seen in these runs:

- The cost Sift stored for each `claude-api` run equals the sum over the requests in the run's log of the API's token counts at list prices.
- From the second request on, each request read the whole conversation so far from the cache and wrote only the last turn's additions; a run that started within five minutes of another read the system prompt from the cache too.
- The 57-file diff is about 150,000 tokens once annotated, so on Claude Haiku 5.5 eight of the thirteen requests were over 100,000 tokens and billed at its higher prices. That is most of the $0.25.
- On Claude Opus 5.5 the first `submit` of the 57-file triage came back with problems, and the model corrected them with one `revise` in the same round. A connection that dropped in the middle of that run was asked for again and the run went on.
- With the limit for a summary lowered to 120,000 tokens for one run of the 57-file pull request on Claude Haiku 5.5, the API summarized the conversation once (183,000 tokens became 4,700), and the run went on from the summary to a triage the validator accepted: 21, 18 and 18 files at the three levels and 8 decisions, against 20, 18, 19 and 7 without a summary, for $0.18.
- Claude Code asks the API for adaptive thinking at effort `medium` on both models, which is what this provider's requests get by default.

Not tested: a model's refusal, a rate limit and a spend limit from the real API (each is tested against a stand-in), and a conversation that reaches the default limit of 500,000 tokens.

### Copilot through its SDK

The `copilot-sdk` provider (`packages/agent/src/copilot-sdk.ts`) runs a triage on GitHub Copilot with the same nine functions, the same system prompt and the same repairs as `claude-api`. It is not the Copilot CLI provider: it starts no `copilot` command and gives the model none of its tools.

**What keeps the model to Sift's functions is a setting of GitHub's runtime, not Sift's code.** The SDK (`@microsoft/copilot-sdk`) starts GitHub's Copilot runtime, a native program shipped with it, as a child process of Sift's and talks to it over its standard input and output. That runtime is a whole coding agent, with a shell, file tools, web fetch, sub-agents, MCP servers, hooks and skills. Sift sets it so that its model is offered only Sift's functions, and the runtime refuses any other tool the model names, when the call is dispatched. If GitHub changed that setting's meaning, or its filter had a bug, nothing of Sift's would stand behind it: unlike `claude-api`, where Sift's own code is all there is. These are the settings, each marked "Condition" in the provider's code:

1. **Empty mode** (`mode: "empty"`). The runtime's other mode, `coding-agent`, loads the working folder's instruction files and ran a hook from it, even with the tool filter on.
2. **Only the caller's functions** (`tools.availableTools: ["custom:*"]`), with every function marked as needing no permission and never deferred to a search tool, and every permission request refused.
3. **The built-in GitHub MCP server off** (`mcp.disabledServers`). Otherwise it connects with the run's token, and an installation token holds the App's permissions.
4. **A child process of its own** (`RuntimeConnection.forSpawnedStdio`). Without it the SDK loads the runtime into Sift's own process, where it shares Sift's environment and ignores the environment and folder below.
5. **An explicit environment**: the program path, the language, a deployment's proxy and certificate names, and the folders below. Without one, the runtime inherits all of Sift's: the API key, the App's private key and the encryption key. The SDK adds the token, `COPILOT_HOME` and `COPILOT_DISABLE_KEYTAR`.
6. **An empty working folder** of the run's, never the checkout. The runtime reads `.github/allowed_models.txt` and `.github/lsp.json` from its working folder, and a pull request could otherwise change the model or start a language server. Sift's functions read git's objects, so the runtime needs no checkout.
7. **No repository above it.** The working folder is an empty repository of its own. Even in empty mode the runtime looks for the repository around its working folder and reads that repository's `.github/allowed_models.txt`; in coding-agent mode it also ran that repository's hook. Without one of its own, the nearest is any repository the data directory is in, such as a clone of Sift with its data in `local/`. The runtime does not heed `GIT_CEILING_DIRECTORIES` for this; that variable is set too, at the run's folder, for git commands.
8. **The runtime's own folders in the run's** (`baseDirectory`, `HOME`, `TMPDIR`), deleted when the run ends with the checkout: its transcript holds the code the model read.
9. **The SDK pinned** to one exact version (2.0.12, runtime 1.0.125). `scripts/copilot-sdk/check.ts` checks conditions 1 to 8 against the real runtime and runs in the image on every change in CI; it must pass before the version changes.

**Checked** in the container image on Linux and on macOS by `scripts/copilot-sdk/check.ts`. It starts the real runtime through the provider, with a stand-in model on the loopback address in place of Copilot's, so it needs no token and spends nothing. Files are planted in Sift's home folder, the checkout, Sift's own working folder and a repository around the data folder: instruction files, skills, agents, and MCP servers, hooks and a language server that leave a marker when they run, plus a model policy file the runtime refuses to start with. Sift's environment holds made-up keys and tokens. The stand-in model calls fifteen built-in tools by name (`bash`, `view`, `create`, `edit`, `web_fetch`, `grep`, `glob`, `task`, `skill`, `sql`, `run_dynamic_workflow`, `write_agent`, `report_intent`, `github-mcp-server-get_me`, `str_replace_editor`) and one of Sift's.

| What | Result |
|---|---|
| Tools offered to the model, in each of three requests | Sift's nine functions, nothing else |
| The fifteen built-in calls | Each refused by the runtime: "Tool '…' does not exist" |
| Anything planted | Nothing ran, and no planted text reached the model |
| The runtime's process | A child process of Sift's, on Linux and macOS |
| The runtime's environment (from `/proc`, Linux) | `PATH`, `HOME`, `TMPDIR`, the git names, `COPILOT_HOME`, `COPILOT_DISABLE_KEYTAR`; none of the made-up secrets |
| Its working folder and home (Linux) | The run's empty folder and the run's home |
| Disk | Its transcript in the run's folder; nothing written to the home folder or the checkout |
| Closing the session (Linux) | The runtime's process ends |

With conditions 1, 2 and 5 off, the same check fails 18 of 31 checks on macOS: the model is offered the runtime's own tools and they run. With only condition 4 off, the runtime runs inside Sift's process and writes to the home folder. With only condition 7 off, the runtime refuses to start the session over the model policy file of the repository around the data folder.

- **One runtime per run.** The client is started at the run's first round, with a token made for that run, and the same session takes the repair rounds; Sift stops the runtime when the run ends. On a server the token is a fresh installation token of Sift's GitHub App on the repository's organization, with only the organization permission "Copilot Requests: read". It lasts an hour, longer than a run may, and is kept for no other run.
- **Events.** `session.start` names the model asked for, `tool.execution_start` a call, `assistant.message` the model's text, and `assistant.usage` each model call with the model Copilot chose (with `auto`) and its tokens. A round ends at `session.idle`, or at `session.error`. Every event of a round is written to `round-<n>.jsonl` in the run's `log`.
- **Cost** is computed from the AI credits the runtime reports for each model call (`copilotUsage.totalNanoAiu`, billionths of a credit), at $0.01 a credit (`USD_PER_AI_CREDIT` in `prices.ts`). When a call reports no credits, or not all of them (`aiCreditsStatus` other than `complete`), the run's cost is unknown: it is stored as none, `usage.raw.callsWithoutCredits` says how many calls, and the log has a line `run.cost_unknown` for it, because the day's money limit cannot count it. It is never stored as 0. A stopped run reports what its finished calls cost.
- **Failures.** The runtime reports a refused token as an error of type `authentication` or `authorization`, or of type `query` with the 401 only in its text, so Sift reads both: locally it says to set a token, on a server that the App needs the permission and the organization must allow requests from App installations. `quota` and `rate_limit` are a limit that passes, with the time it resets from the account's quota when the runtime says. A model the account cannot use (`model_not_found`) is `unknown-model`. The check before a run asks Copilot for the token's quota, a real call that costs nothing: the runtime's own sign-in status accepts any string. On a server, where there is no repository yet to make a token for, the check only starts the runtime.
- **Model.** `auto` by default: Copilot chooses, and the run records what it chose.

**Tested** once against Copilot itself, with the SDK's earlier package (`@github/copilot-sdk` 1.0.34, runtime 1.0.112), on a person's own Copilot Free login (`sift triage honojs/hono#5438 --provider copilot-sdk` with `COPILOT_GITHUB_TOKEN`), on macOS: accepted by the validator without a repair, in 44 s and 7 model calls on `mai-code-2-flash`, 0.53 credits ($0.0053). Tier and attention matched those of the two other providers on the same commit. Its two failed calls were Sift's own refusals of the model's mistakes (a test file that is not in the commit, a line number 0). The pinned version has been run only against the stand-in model of the check.

**Not tested:** an organization paying through an installation token of Sift's App, which needs an organization with Copilot that allows requests from App installations; Copilot's own usage-limit, quota and model errors (only their stand-ins); a long conversation's compaction, which the runtime does by itself.

**What pays for the model.** A provider has a credential: the person's own login to the agent tool (Claude Code and the Copilot CLI, locally only), a token of Copilot's (`copilot-sdk`: the person's own locally, the organization's on a server), or an Anthropic API key (`claude-api`). The key is held by the SDK's client in Sift's own process, and there is no other process to keep it from. Locally it comes from `ANTHROPIC_API_KEY` in the environment `sift` was started in, and a run says so when it is missing; `sift serve` takes it from the same variable. Sift checks the key with a request to the API that costs nothing (`GET /v1/models`). An agent tool is started from one place in its provider.

### Limits

- 20 minutes per run by default, then the run is stopped and marked failed. For `claude-api` the request in progress is ended.
- One run at a time.
- No automatic runs unless the person turns them on.
- On a server: a number of runs a day, for everybody and for each person, and an amount of money a day (section 13).

### Security

PR content is untrusted input to the agent, and a hostile or careless PR can try to steer it. Locally an agent tool runs on the person's machine with their rights, kept to the run's folders by the three layers below. On a server no agent tool is started.

With the `claude-api` provider there is no agent process to keep anywhere. A steered model can still only name one of Sift's nine functions and its arguments, so of the three layers the second is the whole of it: Sift's checks in its own functions, and what those functions are able to do at all. Nothing reads a path the model wrote from the file system except the run's `input` and `skill` folders; the repository comes from git's objects at one commit. This is tested by calling each function directly with what a hostile pull request could make a model send (`apps/cli/test/function-tools.test.ts`): paths with `..`, absolute paths, options, pathspec magic, a tree that holds symbolic links to `/etc/passwd`, to another run's folder, to the database and to the run's own log, commits that are ref names or options, patterns that are options or are built to hang a matcher, pages that do not exist, unknown arguments, and changes to the triage that reach for an object's prototype.

With `copilot-sdk` the same nine functions are the model's only tools, and the same tests hold for them. What keeps the model to them, and away from the runtime's own shell and file tools, is a setting of GitHub's runtime ("Copilot through its SDK" above). That runtime is a process with Sift's rights, outside any boundary: it reads its own folders in the run's folder, git's view of an empty folder, and the network to GitHub's Copilot and API hosts. Nothing of Sift's environment reaches it but what the provider names.

- The agent has no shell. Three layers keep it to the run's folders, and none of them depends on the operating system:
  1. **Claude Code's tool list and permission rules.** The only built-in tools are Read, Grep, Glob, Write and Edit; Write and Edit are allowed for `sift-triage.json` alone; the file tools are confined to the worktree and the run's `input`, `out` and `skill` folders; the only other tools are Sift's three, allowed by name; no other MCP server, no instruction file, skill or setting of the checkout's or the person's.
  2. **Sift's checks in its own tools.** None takes a command. Every path argument is resolved to its real path and refused when it leaves the worktree, starts with `-` or `:`, or leads out through a symbolic link; a commit must be `head`, `base` or a commit id. Git runs with fixed arguments, without the person's configuration, with every transport and lazy fetching off, so nothing reaches the network. `validate` reads only the output file, and not through a link.
  3. **A hook.** Before each call of a file tool, Claude Code asks Sift's server; Sift resolves the real path of every path the call names and denies anything outside the run's folders, and any write but `sift-triage.json`. If the hook could not be reached, the first two layers would still apply.

  None of these three is an operating-system sandbox: the checks are made by Claude Code and by Sift, inside their own processes, before a file is opened. The hook fails open: when its address does not answer, Claude Code lets the call through, so it is a second line and not a boundary. 21 attempts to get around them were tried against Claude Code in a prepared run, and all were refused.
- Owner guidance (`CLAUDE.md`, `REVIEW.md`, `.sift/review.md`, `CODEOWNERS`) is given to the agent as it is at the merge base, so the author of the pull request cannot change it for their own triage.
- What this does not stop, with any provider: anything in the checkout reaches the model, and text in the PR can still steer what the agent writes. Locally, Claude Code keeps session transcripts, with the code it read, under `~/.claude/projects`.
- It works in Sift's own clone, never in a checkout the person uses.
- Sift validates the output strictly, enforces length limits, and the UI renders every string as plain text.
- Nothing in Sift acts automatically on a triage result. A manipulated triage can mislead a reviewer but cannot approve or merge.
- Nothing of the operating system surrounds an agent tool: locally it has the person's own rights, as every tool they run has. On a server, where one deployment holds many people's code, no agent tool runs, and the model can do only what Sift's functions do.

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
| `tracked_repos` | The repositories each person added, whose open pull requests are all in their inbox |
| `saved_views`, `prefs` | Inbox filters and a person's settings |
| `sessions` | Server mode only: one row per sign-in, found by the SHA-256 of its cookie, with the person's GitHub token and refresh token encrypted, their expiry, and when it was last used. Local mode stores no token |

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
| Resolving and unresolving a thread | GraphQL `resolveReviewThread` and `unresolveReviewThread`. Locally only: on a server, a link to the thread on GitHub (section 13) |
| A comment on the pull request as a whole | GraphQL `addComment` |
| A review, with its text, its verdict (Comment, Approve, Request changes) and every pending comment | GraphQL `addPullRequestReview` with `event` and `threads`, in one request, so a failure leaves nothing half-sent on GitHub |

New comments and replies go over REST because GraphQL's `addPullRequestReviewThread` and `addPullRequestReviewThreadReply` put them in a pending review, and start one when there is none. GitHub allows one pending review per person and pull request. When the person has one, started on github.com, Sift says so and links to it, and does not touch it: GitHub then refuses every other review, comment on lines and reply from them, so Sift offers none of these, while comments for Sift's own review can still be written and wait in Sift.

Locally, the token needs the `repo` scope (`public_repo` for public repositories) or, for a fine-grained token, Pull requests: read and write. On a server, the App's permissions decide (section 13), and a refusal names them.

- **Pending comments stay in Sift** (`draft_comments`) until the review is submitted. Each keeps the head commit and the diff lines it was written on. When the pull request moves on, a pending comment whose lines are the same at the same numbers in the new diff is sent; any other is shown with Move and Discard, and the review cannot be submitted until each is moved to a line of the current diff or discarded. A review is also refused when the page that submits it shows an older head than GitHub's. Nothing is sent to a line the person did not see.
- **Comments go on the current diff only.** On the diff of an older triaged commit the controls are disabled and say why.
- **Discuss** on a decision opens a thread on its primary anchor (the first), with the decision's title quoted, and stores a `discuss` answer with the thread's id. It needs a triage of the current head. Withdrawing the answer leaves the thread on GitHub.
- **Submitting a review** stores the head commit as the person's last reviewed commit. GitHub does not let anyone approve, or request changes on, their own pull request; Sift offers only Comment there.
- **What is typed survives** a refresh of the page's data, a failed send and a reload of the tab: forms and their text are kept outside the page's data and in the tab's session storage.

What else a person does in Sift (decision responses, viewed walkthrough steps, the last reviewed commit, saved views) stays in their own Sift.

- **Who answers what.** The author of the pull request confirms decisions found in the code as intended; a decision stated in the description needs no answer from them. Anyone else agrees with a decision. The server checks this, not only the page.
- **Answers and viewed steps belong to one triage.** A new triage, of a new head or of the same one, starts with none; the old rows stay in the database.
- **Every write** is refused when a page of another website sends it. A write that fails puts the control back as it was, with the reason next to it.

**A consequence of running locally:** each person's Sift holds only their own answers, and each person runs their own triage. Two reviewers do not see each other's answers and may get slightly different triages of the same PR. On a server there is one triage per head commit for everyone, and answers are still each person's own.

## 12. Running

- **Locally:** clone the repository, then `pnpm install`, `pnpm build` and `pnpm sift`. It starts the server on port 7438 of localhost and opens the browser. Requirements on the machine: macOS, Node 24, pnpm, git, the `gh` tool signed in, and one agent tool signed in.
- **Without signing in to anything:** `pnpm sift --sample` serves the sample pull request in several states from a stand-in for GitHub, with a temporary data directory.
- Settings live in `~/.sift/config.json`; data in `~/.sift/sift.db`; clones in `~/.sift/repos`. The `--data-dir` flag or the `SIFT_DATA_DIR` environment variable moves all three somewhere else.
- **As a server:** `sift serve`, usually in the container image, behind HTTPS; people sign in with GitHub (section 13). `docs/deploy.md` is the guide.
- `sift backup <file>` copies the database to one file while Sift runs, and `sift restore <file>` puts it back (section 13).
- Locally, the server listens on the loopback address only and refuses requests whose `Host` header is not localhost. Requests that change something are refused when a page of another website sent them. Every response carries a Content-Security-Policy that lets a page load scripts, images, fonts and data from Sift only, and no frames.

## 13. Server mode

`sift serve` starts the server without opening a browser and without reading or writing `config.json`. Every setting comes from the environment and becomes the same settings object the file gives; `sift serve --help` lists the variables. A missing or wrong variable stops the start with one sentence that names it, and never with a secret's value. `sift serve --sample` serves the sample without sign-in, a token or a key, and only on the loopback address.

| Topic | Server mode |
|---|---|
| Who the person is | Whoever signed in with GitHub in the browser, through Sift's GitHub App. `gh` is never asked |
| What runs triage | `claude-api`, the default: no agent tool is started. Or `copilot-sdk`: GitHub's Copilot runtime with Sift's functions as the model's only tools (untested with an organization). `SIFT_AGENT_PROVIDER=claude` and `=copilot` are refused with a sentence that says what to set: Claude Code and the Copilot CLI run only locally, on a person's own login, and neither is in the image |
| What pays for runs | The deployment's Anthropic API key, held in Sift's own process. With `copilot-sdk`, the Copilot of each repository's organization, through an installation token of Sift's App made for each run; the App then needs the organization permission "Copilot Requests: read" (`pnpm github-app --copilot`), and the organization must allow Copilot requests from GitHub App installations |
| Addresses | Listens on `SIFT_LISTEN_ADDRESS`, any address. `SIFT_PUBLIC_URL` is `https://`, or `http://` on a loopback address. The `Host` check and the check of requests from other websites accept localhost and the host of `SIFT_PUBLIC_URL`; `GET /api/health` answers any host, for a load balancer's probe, and names no file |
| Settings page | The person's own settings, then what the deployment set, read only: the variables, never a file path or a secret |
| What keeps a run in its folders | The model can only call Sift's own functions, and Sift's code is what runs (section 7). With `claude-api` no other process exists; with `copilot-sdk`, GitHub's runtime is set to offer nothing else and refuses anything else, which `scripts/copilot-sdk/check.ts` checks in the image. Nothing of the operating system is put around a run, so Sift starts on any host. `SIFT_RUN_BOUNDARY`, a variable of earlier versions, is ignored, with one line in the log that says so |
| What bounds the spending | Limits for a day on runs, on each person's runs, and on money |
| Logs | One JSON line per event on standard output: start and stop, the App and key checks, sign-ins and sign-outs, inbox refreshes, each run's queueing, phases and end with its tokens and cost estimate, runs a limit refused, failed requests. No code, token or key; a person turned away is not named |

### Signing in

- **The App.** `SIFT_GITHUB_APP_ID`, `…_CLIENT_ID`, `…_CLIENT_SECRET` and `…_PRIVATE_KEY` (or `…_PRIVATE_KEY_FILE`) name it. `pnpm github-app` creates one from a manifest. Its permissions: Metadata read, Pull requests read and write, Contents read, Checks read, Commit statuses read; with `--copilot`, also the organization permission Copilot Requests read. Resolving a thread would need Contents write, which also lets the App push code; the App does not ask for it, and a thread offers "Resolve on GitHub" instead.
- **The flow.** GitHub's web flow for a GitHub App: `/auth/sign-in` sends the person to GitHub with a random `state` (also in a short-lived cookie) and a PKCE challenge; `/auth/callback` checks the state against both, trades the code for a token pair, and asks GitHub who the person is and which installations of the App reach them. `/auth/sign-in?return=` brings them back to the page they asked for, on Sift only.
- **Who may sign in.** `SIFT_ALLOWED_USERS` (logins) and `SIFT_ALLOWED_ORGS` (organizations). A person is let in when their login is listed, or when the App's installation on a listed organization reaches them (`GET /user/installations`), which needs no organization permission, so a repository admin can still install the App. Anyone else gets a page that says so; their token is revoked at GitHub and nothing about them is stored. A person whom no installation reaches is signed in and told where to install the App. The check is repeated for every session while it is used (the installations are kept five minutes per person), so a person taken off the lists, or no longer reached by a listed organization's installation, is signed out; when GitHub cannot list the installations, the session stands.
- **The session.** A cookie `__Host-sift-session`: HttpOnly, Secure, SameSite=Lax, path `/`, no domain. The `sessions` row is found by its SHA-256. The person's token and refresh token are stored encrypted with AES-256-GCM under `SIFT_ENCRYPTION_KEY`, bound to the row; nothing else of a session is secret. `/auth/sign-out` deletes the row and revokes the token.
- **Renewing.** A user token lasts eight hours, its refresh token six months, and a refresh token works once: after a refresh the old pair is dead. So one refresh runs at a time per session, the new pair is stored before it is used, and requests that found the old token expired wait for it. A token is renewed shortly before it expires, and when GitHub refuses it. When GitHub refuses the refresh too, the session ends: the API answers `401` with `signed-out`, and the page loads the sign-in page.
- **Without a session** nothing is served but the sign-in page and, under `/api`, `401` `signed-out`; `/auth/*` and `/api/health` are the exceptions.

### Many people

- **Per person.** `GitHubAccess` is one interface: locally the `gh` token, on a server the signed-in person's token (`auth/access.ts`). Each request finds its person from the session (`people.ts`): their access, their inbox, their page and diff caches. Inbox entries, added repositories, saved views, preferences, answers, viewed steps, drafts and the last reviewed commit carry their login, as locally.
- **The inbox** is refreshed with each person's own token, in the background only for people who used Sift in the last 30 minutes. A user token of the App reaches the private repositories of the App's installations, as far as the person can read them, and public repositories; the inbox search silently leaves out the rest, even the person's own private repositories. The account menu names the installations and links to installing the App on more.
- **Triage runs.** One triage per head commit for everyone. A run records who caused it; a run someone asked for, or caused by opening a page, reads and fetches with their token, or with an installation token of the App when their session has ended meanwhile. An automatic run uses an installation token, made with the App's private key (a JWT, then the repository's installation) and kept until shortly before its hour is over. Automatic triage is on for everyone when `SIFT_TRIAGE_AUTO` is, and each person can turn it off for themselves.
- **Missing permissions** are the installation's, not the person's: what GitHub withholds (a pull request's commits, and with them the checks) is shown with the permission the App needs, and refusals of writes and of git name the App's permission instead of token scopes.

### Who may see what

- **One rule, in one place.** Every route under `/api/repos/{owner}/{name}/` passes one check first: GitHub, asked with this person's token (`repository(owner, name)`), says they can read the repository. The answer is kept for two minutes per person. When they cannot, the answer is `404` "not found", the same as for a repository that does not exist; it covers the pull request, its stored triage and diff, its runs, answers, drafts, comments and every write. Locally the check is skipped: there is one person, and GitHub already decides what the token reads.
- **Caches** of what GitHub said about a pull request are per person. Stored triages and diffs are shared and sit behind the check.
- **The queue** shows runs of repositories the person cannot read as "another run", without the repository, number, title, commit or errors.
- **A run's log** (its folder under `runs/`) is not served to anybody.
- **The inbox** holds only what the person's own token found, as of their last refresh.
- **Not built:** removing one person's data on request, and an admin page.

**The image.** A build stage builds the web app and installs the command's production dependencies, among them the Copilot SDK with its runtime for Linux; the run stage has Node 24, git and tini, and no agent tool. It runs as the image's `node` user, keeps all data in the `/data` volume, has a health check on `/api/health`, and passes `SIGTERM` to Sift, which stops a running run and marks it interrupted, as Ctrl+C does. The data directory must be a disk that behaves like a local one (a Docker volume; not a network file share, where SQLite's locking fails, and not a folder of a Mac shared into Docker Desktop).

### Limits and spending

- **Three limits for a day** of UTC, from the environment: runs for everybody (`SIFT_LIMIT_RUNS_PER_DAY`, 200), runs one person may cause (`SIFT_LIMIT_RUNS_PER_PERSON_PER_DAY`, 50) and dollars (`SIFT_LIMIT_USD_PER_DAY`, 20). `0` turns one off.
- **What counts.** A run counts from when it waits in the queue: waiting, running, or one whose agent ran, however it ended. A run that ended while Sift prepared it (GitHub or git failed, the head moved) spent nothing and does not count. Money is the sum of the cost of each run, which Sift computes from the API's own token counts at list prices, or for `copilot-sdk` from the AI credits Copilot reports (section 7); a run stopped mid-way reports what its finished requests cost. A Copilot run whose credits are not all reported has no cost: it counts as a run, is missing from the sum, and the log says so (`run.cost_unknown`).
- **At a limit** Sift queues no new run until the day ends. Asking for one answers `429` with a sentence that names the limit and when it ends, shown where the button is; opening a page and automatic triage start none. A request for a head that already has an active run joins it and is not refused. Costs are known only when runs end, so a waiting run whose turn comes after the day's money is spent does not start: it fails with the limit's sentence. A run that has started is not stopped by a limit.
- **Automatic runs stop first,** at 80% of each limit, so the rest of the day is for runs people ask for.
- **The settings page** shows the runs and the cost of today and of this month, the limits, and for each person the runs they caused (today, this month, how many automatic) and their cost. No repository, pull request or title is in it, and every signed-in person sees it: there is no admin.
- The limits bound what Sift starts. The bill is the key's; a spending limit on the key's workspace in the Claude Console holds whatever Sift does. With `copilot-sdk` the bill is each organization's, and GitHub offers no budget per App or installation: the organization's own Copilot budget, set to stop at its limit, is the hard cap.

### Backup, restore and update

- **What a backup is.** The database is what cannot be made again; clones are fetched again by the next run and the folders of runs are logs. `sift backup <file>` writes one whole snapshot of the database (SQLite's `VACUUM INTO`, one read transaction) while Sift runs; `-` writes it to standard output, which is how it leaves a container (`docker exec sift sift backup - > file`).
- **Restore.** `sift restore <file>` checks that the file is a whole database of Sift's and makes it the database of a data directory. It refuses a directory that has one unless `--replace` is given, and with it refuses while another process has that database open. Sign-ins in a backup are encrypted with `SIFT_ENCRYPTION_KEY`: under another key, people sign in again.
- **Update.** A new image on the same data directory. Migrations run at start. Stopping Sift stops a run in progress, which is marked `interrupted`; queued runs start after the restart.

`docs/deploy.md` has the commands.

