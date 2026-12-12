# Running Sift on your machine

Sift runs on your own Mac. One command starts it and opens it in your browser. It uses the GitHub login and the coding agent you already have, and your code stays on your machine.

## What you need

- A Mac, with Node 24 or newer, pnpm and git.
- A GitHub login: the `gh` command-line tool signed in (`gh auth login`), or a token in `GITHUB_TOKEN`.
- To get triages: Claude Code installed and signed in. Or the GitHub Copilot CLI, or an Anthropic API key (see "Choosing what writes the triage" below).

## Start it

```
pnpm install
pnpm build
pnpm sift
```

Sift opens at http://localhost:7438. Leave the terminal running; press Ctrl+C to stop Sift.

The header shows whose GitHub account Sift is using and where the login comes from. If you sign in, sign out or switch accounts with `gh`, Sift notices within a minute; you do not need to restart it.

## Try it without signing in to anything

```
pnpm sift --sample
```

This shows a made-up pull request in several states, with a finished triage, without GitHub, a token or an agent. Nothing you do there is kept.

## Opening a pull request

Any GitHub pull request link works in Sift if you swap the host: `https://github.com/acme/shop/pull/88` becomes `http://localhost:7438/acme/shop/pull/88`. You can also paste a GitHub link into the inbox's search box.

## Settings

The **Settings** page shows how triage is set up: which agent runs it, who pays for it, which model, whether automatic triage is on, the time limit for a run, whether the agent is ready (with a button to check again), and the runs waiting or running.

Settings are read from a file when Sift starts. The Settings page shows its path with a copy button. To change a setting, edit the file and start Sift again.

| Setting | What it does | Default |
|---|---|---|
| `agent.provider` | What writes the triage: `claude` (Claude Code), `copilot` (Copilot CLI), `claude-api` (the Anthropic API with your key) or `copilot-sdk` (Copilot through your token) | `claude` |
| `agent.model` | Which model to use | The provider's default: Claude Haiku 5.5 |
| `agent.effort` | How hard the model thinks: `low`, `medium` or `high`. A model that takes no effort level keeps its own | `medium` |
| `triage.auto` | Triage every pull request that requests your review, after each inbox refresh | Off |
| `triage.timeoutMinutes` | Stop a run after this many minutes | 20 |
| `sync.intervalMinutes` | How often the inbox refreshes from GitHub | 3 |
| `port` | Where Sift listens | 7438 |
| `openBrowser` | Open the browser when Sift starts | On |

Automatic triage is off by default because every run spends your agent subscription or your API key.

## Choosing what writes the triage

| Choice | Pays | Set |
|---|---|---|
| Claude Code (default) | Your Claude subscription | Nothing; just be signed in to Claude Code |
| GitHub Copilot CLI | Your Copilot subscription | `"provider": "copilot"`. Not yet tried against the real tool |
| Anthropic API | Your API key, a cent or two per small pull request on the default model | `"provider": "claude-api"`, and start Sift with `ANTHROPIC_API_KEY` set |
| Copilot without the CLI | Your Copilot account | `"provider": "copilot-sdk"`, and start Sift with `COPILOT_GITHUB_TOKEN` set |

If the chosen agent is not installed or not signed in, Sift says so on the page and in the inbox, and does not start runs on its own until it is fixed. Asking for a run always tries.

## Useful options

| Command | What it does |
|---|---|
| `pnpm sift --no-open` | Start without opening the browser |
| `pnpm sift --port 7439` | Use another port |
| `pnpm sift --data-dir <folder>` | Keep settings and data somewhere other than `~/.sift` |
| `pnpm sift --no-poll` | Do not refresh from GitHub in the background |
| `pnpm sift triage <pull request>` | Triage one pull request from the terminal (`owner/name#123` or its GitHub link) |
| `pnpm sift --help` | Every option |

## Where your data is

Everything lives in `~/.sift` (or the folder you chose): the settings file, the database, Sift's own copies of the repositories it triages, and the logs of the last ten runs. Sift never touches a checkout you work in. It does not store your GitHub token.

## Limits

- Sift runs on macOS. It does not start on Windows.
- Each person runs their own Sift, so two reviewers do not see each other's decision answers and may get slightly different triages. For one shared Sift, see [team server](../team-server/product.md).
