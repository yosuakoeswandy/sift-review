# Triage runs

A triage is the risk tier, attention levels, decisions and walkthrough of one pull request at one commit. A **triage run** is Sift asking an AI agent to write one. This page is about when runs happen, what you see while they work, and what they cost.

## When a run starts

| Trigger | When |
|---|---|
| **You open a pull request** | It has no triage for its latest commit |
| **You ask** | **Triage this pull request**, **Run again** or **Try again** in the header |
| **Automatically** (off by default) | After each inbox refresh, for pull requests that request your review |
| **From the terminal** | `pnpm sift triage owner/name#123` |

Opening a page or an inbox refresh does not start a run when the pull request is merged or closed, when the last run for that commit failed or was cancelled, or when the agent cannot run (not installed or not signed in). Asking always starts one.

After a push, the triage of the old commit stays visible, marked as from an older commit, and a run for the new commit starts when you open the pull request.

## While it runs

The inbox row and the header show **Analyzing**. Open it to see what the run is doing and for how long:

| Phase | Means |
|---|---|
| Waiting behind N other runs | Runs go one at a time. Runs you started go ahead of automatic ones |
| Preparing | Fetching the pull request and checking the agent is ready |
| Analyzing | The agent is reading the change and writing the triage |
| Checking the result | Sift checks the triage against the diff |
| Repairing, round 1 of 3 | The check found problems and the agent is fixing them |
| Storing the triage | Saving it |

A small pull request takes around a minute; one with dozens of files several minutes. A run is stopped after 20 minutes by default.

You can **cancel** a run while it waits or works. A cancelled run is not started again on its own; ask for one when you want it.

When a newer commit arrives while a run works on an older one, the older run is replaced by one for the newer commit.

## Model and effort

Unless you choose otherwise, every run uses Claude Haiku 5.5 at **medium** effort, whichever agent runs it. Effort is how hard the model thinks before it answers: `low` is faster and cheaper, `high` slower and dearer. Change it with `agent.effort` in `config.json`, `--effort` on `sift triage`, or `SIFT_AGENT_EFFORT` on a team server; the Settings page shows the current one.

When a model cannot take an effort level, Sift does not fail the run: the model uses its own default. With Copilot through its SDK this happens with `auto`, and with any model Copilot does not list an effort for. The triage's "Made by" line names the effort a run used, and leaves it out when the model kept its own.

## When a run fails

The header shows **Triage failed** with the reason, and **Try again**. Common reasons:

- The agent is not installed, not signed in, or too old. Sift says which and what to do. The Settings page also shows whether the agent is ready, with a button to check again.
- You reached a usage limit of your agent subscription. The message says when it resets.
- The run took longer than the time limit.
- On a team server, the day's limit on runs or money is reached. See [team server](../team-server/product.md).

If you stop Sift while a run is working, that run is marked interrupted; runs that were waiting start when Sift starts again.

## What a run costs

Runs spend whatever pays for the agent:

| Agent | Paid by |
|---|---|
| Claude Code, the GitHub Copilot CLI | Your own subscription |
| Claude API | The Anthropic API key. Roughly one to two cents for a small pull request on the default model, and 25 to 35 times that on the largest model |
| Copilot without the CLI | Your Copilot account, or on a team server, the Copilot of the repository's organization |

That is why automatic triage is off unless you turn it on.

## What the agent sees

The agent reads the pull request: its description, the diff, and the repository's code at that commit. It also reads the repository's review guidance (`CLAUDE.md`, `REVIEW.md`, `.sift/review.md`, `CODEOWNERS`) as it was before the pull request, so a pull request cannot rewrite the instructions for its own triage.

The agent cannot run commands, cannot change your code, and can write only its triage. It works in Sift's own copy of the repository, never in a folder you work in.

Text in a pull request can still try to steer what the agent writes. A triage can mislead, but it cannot approve, merge or comment: nothing happens automatically because of one. Every string the agent writes is shown as plain text.

## Two people, two triages

On your own machine you triage with your own agent, so a colleague with their own Sift may get a slightly different triage of the same pull request. On a team server there is one triage per commit for everyone.
