# Triage runs: technical

A triage run takes a pull request at one head commit and produces an accepted `sift-triage.json` stored with its diff. It is the one part of Sift that gives untrusted input (the pull request) to a model, so most of its design is about what the agent can reach. Detail: `docs/architecture.md` section 7, which has every flag, tested version, measured time and cost, and security finding.

## Parts

| Part | Where |
|---|---|
| Queue and its worker | `apps/cli/src/triage/queue.ts` |
| One run, from prepare to ingest | `triage/run.ts` |
| Agent readiness check | `triage/check.ts` |
| Sift's clone and the run's worktree | `triage/clones.ts`, `triage/git.ts` |
| Run inputs and the prompt | `triage/inputs.ts`, `triage/prompt.ts` |
| Tools for agent tools (MCP server, hook) | `triage/mcp-server.ts`, `triage/tool.ts` |
| Functions for tool-less providers | `triage/function-tools.ts`, `triage/agent-tools.ts`, `triage/safe-path.ts` |
| Validation and storage | `triage/ingest.ts`, `packages/validator` |
| Daily limits (server) | `triage/limits.ts` |
| Providers | `packages/agent` |
| The method the agent follows | `skills/sift-pr-triage/SKILL.md` |

## Lifecycle

```mermaid
flowchart LR
    T[Trigger] --> Q[Queue] --> P[Prepare] --> R[Run the agent] --> C{Check}
    C -- ok --> S[Store] --> D([succeeded])
    C -- problems --> F[Repair, at most 3 times] --> R
```

A cancelled run ends `failed` with `failure_kind` `cancelled`, and counts as a failure for the automatic triggers.

1. **Trigger.** Opened, asked, or automatic. The trigger is recorded on the run, because it decides priority and whether a failure blocks the next automatic attempt.
2. **Queue.** A `triage_runs` row, run by one worker in the Sift process. One run at a time; asked and opened runs before automatic ones. A run for a newer head supersedes queued or running runs of older heads. At exit the running run's process group is killed and marked `interrupted`; at start, leftover `running` rows become `interrupted` and queued rows run.
3. **Prepare.** Check the agent is installed and signed in. Fetch into Sift's own bare, partial clone (`repos/<owner>/<name>/.git`), check out the head in a worktree for the run, compute the diff of record as `git diff --find-renames <merge base> <head>`, and write the run's inputs: `pr.json`, `pr.diff`, and the owner guidance files as of the merge base. Git uses the person's token in each command's environment only.
4. **Run.** Hand the agent the skill, the inputs and Sift's tools, and let it write the triage. The agent runs Sift's validator itself while it works.
5. **Check and repair.** Sift validates the output against its own copy of the diff and checks that it names this pull request and head. On failure it resumes the same agent session with the problems, at most three times.
6. **Ingest.** Store the JSON and the diff in `triages` and `diffs`. Remove the worktree; keep the folders of the last ten runs.

The page polls `GET …/pulls/:n/triage` every 1.5 seconds during a run; it reads only the database, never GitHub.

### Trigger and queue

Opening a page and the inbox refresh start a run only when it is wanted; asking always does. The queue's own code (`TriageQueue`) decides which run goes next.

```mermaid
flowchart TD
    O[Page opened] --> W
    I[Inbox refresh, automatic triage on] --> W
    W{"Wanted? Open, no triage of the head,<br/>last run did not fail, agent ready"}
    W -- no --> N([No run])
    W -- yes --> E
    A[Asked] --> E
    E{Enqueue} -- "a run of this head is queued or running" --> U([Reuse it])
    E -- "the day's limit is reached" --> L([Refused])
    E -- otherwise --> Q[("New run: queued<br/>older heads' queued runs superseded")]
    Q --> K["Worker picks the next run:<br/>asked and opened first, then oldest"]
    K --> M{"Day's money spent<br/>while it waited?"}
    M -- yes --> X([failed: usage-limit])
    M -- no --> R([running])
```

`sift triage` skips the queue and calls the run directly.

### Prepare

The run reads the pull request again and stops if its head has moved; the run for the new head takes over.

```mermaid
flowchart TD
    A[Read the pull request from GitHub] --> B{Head moved while queued?}
    B -- yes --> S([superseded])
    B -- no --> C[Check the agent is ready]
    C --> D[Fetch into Sift's own clone, find the merge base]
    D --> E{Head moved while fetching?}
    E -- yes --> S
    E -- no --> F["Write the inputs: pr.diff, pr.json,<br/>guidance at the merge base, the skill"]
    F --> G[Check out the head in the run's worktree]
    G --> H[Give the agent its tools]
```

What the agent gets depends on the provider. See [Providers](#providers).

```mermaid
flowchart LR
    H{Provider} -- "claude-api, copilot-sdk" --> F["Sift's nine functions,<br/>reading git objects at the head"]
    H -- claude --> M["MCP server for the run,<br/>plus a hook on file tools"]
    H -- copilot --> C[Two commands: validate, annotate]
```

### Run, check and repair

```mermaid
flowchart TD
    A["Agent round<br/>(it validates as it works)"] --> B{"Sift checks the output against its own diff,<br/>this pull request and this head"}
    B -- ok --> S["Store in one transaction:<br/>diff, triage, run"] --> D([succeeded])
    B -- "problems, fewer than 3 repairs" --> R[Resume the same session with the problems] --> A
    B -- "problems after 3 repairs" --> F([failed: invalid-output])
```

After every run, whatever its end, Sift removes the worktree, keeps the folders of the last ten runs, and starts the next queued run.

### How a run ends

The status of a `triage_runs` row:

```mermaid
stateDiagram-v2
    [*] --> queued
    [*] --> running: sift triage
    queued --> running: the worker starts it
    queued --> superseded: a newer head is queued
    queued --> failed: cancelled, or the day's money is spent
    running --> succeeded: the triage is stored
    running --> superseded: the head moved
    running --> failed: error, time limit, cancelled, Sift stopped, invalid output
    succeeded --> [*]
    superseded --> [*]
    failed --> [*]
```

### A run's folder

| Folder | Holds |
|---|---|
| `checkout` | The worktree at the head commit, removed after the run |
| `input` | `pr.json`, `pr.diff`, owner guidance |
| `out` | `sift-triage.json`, the only file that may be written |
| `skill` | A copy of the triage skill, alone in its folder |
| `log` | Event streams, prompt, validator output |

## Providers

All providers implement `AgentProvider` (`packages/agent`): start a round, resume for a repair, report usage and cost, and map failures to common kinds (`api-key`, `usage-limit`, `unknown-model`, …).

| Provider | What runs | Credential | Where |
|---|---|---|---|
| `claude` | Claude Code, non-interactive | The person's Claude login | Local only |
| `copilot` | GitHub Copilot CLI, programmatic mode | The person's Copilot login | Local only; written from documentation, not yet run against the real tool |
| `claude-api` | No process: a loop over the Anthropic API inside Sift | An Anthropic API key | Local and server (server default) |
| `copilot-sdk` | GitHub's Copilot runtime, started through its SDK, with Sift's functions as its only tools | The person's Copilot token, or on a server an installation token of Sift's App per run | Local and server |

**Model and effort.** Every provider defaults to Claude Haiku 5.5 (`claude-haiku-5-5`, or `claude-haiku-5.5` as Copilot names it). The effort (`low`, `medium` or `high`; `EFFORT_LEVELS` in `packages/agent/src/types.ts`) comes from `agent.effort`, `SIFT_AGENT_EFFORT` or `sift triage --effort`, and is `medium` by default. It goes to the provider in `SessionOptions.effort`, and the provider reports in `RoundResult.effort` what it gave the model, or null when it left the model's default:

| Provider | How the effort is passed | When it is left unset |
|---|---|---|
| `claude` | `--effort <level>` | Never |
| `copilot` | `--reasoning-effort=<level>` (documented; the provider is untested) | Never |
| `claude-api` | `output_config.effort` in every request | Never: every model in the price table takes the three levels |
| `copilot-sdk` | `inference.reasoningEffort` in the session's options | When `listModels()` does not list the level for the model: `auto`, a model without efforts, or a listing that fails, takes over 15 seconds or outlasts the run |

The run's row stores the effort next to the model (`triage_runs.effort`, null when it was left unset), and the API returns it with each run and with the shown triage.

**Why two families.** An agent tool on the person's own login means Sift never handles model credentials and whatever subscription they have just works; it is right for one person's own machine. A shared server holds many people's code, so there it starts no agent tool: the model can call only Sift's own functions.

### With an agent tool (`claude`, `copilot`)

The tool runs as a child process with the worktree as its working directory, a minimal environment without tokens, and an explicit model. It has no shell: only file tools, plus three tools served by a small MCP server inside Sift for the run: `validate`, `annotate` (the diff with the validator's line numbers) and `git` (log, show, blame, a file at a commit, with fixed arguments).

Three layers keep it to the run's folders:

1. The tool's own tool list and permission rules: file tools confined to the run's folders, writes only to the output file, no instruction files, skills or settings from the checkout or the person.
2. Sift's checks in its own tools: no command arguments, every path resolved and refused if it leaves the worktree or starts with `-` or `:`, git without the person's configuration and without network.
3. A hook: before each file-tool call, the tool asks Sift, which resolves every path and denies anything outside the run's folders.

None is an operating-system sandbox. The architecture document records why (the agent tool's sandbox does not cover its own file tools) and the attempts made to get around them.

### Without an agent tool (`claude-api`, `copilot-sdk`)

The model gets nine functions and nothing else: `input`, `annotate`, `list`, `search`, `read`, `git`, `submit`, `revise`, `validate`. Sift's own code runs each call:

- **The repository is read from git's objects at the head commit,** never from the checkout's files: `list` is `git ls-tree`, `read` is `git show <head>:<path>`, `search` is `git grep <head>`. A symbolic link is a name and one line of text; nothing follows it.
- **The result is handed over, not written.** `submit` takes the whole triage, `revise` changes parts of it by JSON Pointer; Sift writes the output file and answers with the validator's verdict.
- **No argument can hold up Sift.** Searches stop after ten seconds or four megabytes; globs match in bounded time; answers are paged at 40,000 characters.
- **Every function is tested against hostile input** in `apps/cli/test/function-tools.test.ts`: traversal, absolute paths, options, pathspec magic, symbolic links out of the tree, crafted patterns.

For `copilot-sdk`, what keeps the model to these functions is a set of settings of GitHub's runtime, not Sift's code. They are marked "Condition" in `packages/agent/src/copilot-sdk.ts`, the SDK is pinned to one version, and `scripts/copilot-sdk/check.ts` verifies them against the real runtime before any version change.

## Cost

Agent tools report their own estimate. For `claude-api` Sift computes cost from the API's token counts at the list prices in `packages/agent/src/prices.ts`, and refuses a model without prices so no run goes uncounted. For `copilot-sdk` it uses the AI credits the runtime reports; a run whose credits are not all reported has an unknown cost, stored as none, never as zero.

## Trust boundaries

- Pull request content is untrusted input. It reaches the model and can steer what it writes.
- Owner guidance is read at the merge base, so the author cannot change the instructions for their own triage.
- The output is validated strictly against Sift's own copy of the diff, with length limits and no unknown fields, and rendered only as plain text.
- Nothing acts automatically on a triage: it can mislead a reviewer, not approve or merge.

## Changing this area

- A new function, or a new argument of one, takes no command, address or absolute path, sends every path through `safe-path.ts`, reads from git's objects, and gets hostile cases in `function-tools.test.ts`.
- A change to the triage JSON updates the skill's `schema.md`, `packages/schema`, the validator and the Python validator together.
- No test starts a real agent tool or calls a real API: use `fakeProvider`, `fakeAnthropic` or `fakeCopilot` from `@sift/agent`.
