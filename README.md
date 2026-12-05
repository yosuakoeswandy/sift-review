# Sift

A pull request review tool that helps reviewers spend attention where it matters: how risky a change is, which files to read closely, which decisions a person should confirm, and a walkthrough of the diff in reading order.

Sift runs on your own machine. It reads pull requests with your GitHub login, and a coding agent you are already signed in to (Claude Code, or the GitHub Copilot CLI) writes the triage. What Sift writes to GitHub is what you do there as a reviewer: comments, replies, resolving threads, your review and the Viewed mark of a file you tick.

## Run it

Needs macOS, Node 24 or newer, pnpm, git, and a GitHub login: the `gh` command-line tool signed in (`gh auth login`), or else a token in `GITHUB_TOKEN`. To triage pull requests you also need Claude Code installed and signed in.

```
pnpm install
pnpm build
pnpm sift
```

This serves the app on http://localhost:7438 and keeps settings and data in `~/.sift`. `pnpm sift --help` lists the options.

To look around without a GitHub login, run `pnpm sift --sample`. It shows a made-up pull request.

A triage run gives the pull request's diff and the files it reads to the coding agent, and spends your agent subscription. Runs start when you open a pull request without a triage or ask for one; automatic runs after an inbox refresh are off unless you turn them on in `~/.sift/config.json`.

## Known limitations

- Sift runs on macOS. It does not start on Windows. Its tests also run on Linux, but nobody has triaged a pull request there.
- The triage agent has no shell, only file tools and Sift's own tools, kept to the run's folders by Claude Code's permission rules and Sift's checks. That is not an operating-system sandbox.
- The Copilot provider has never run against the real tool.

### Help test the Copilot provider

If you have a Copilot licence and the Copilot CLI signed in:

```
pnpm sift triage <owner/name#number> --provider copilot
```

Then open an issue with what it printed and the files in `~/.sift/runs/<run id>/log`. Check them first: the log holds what the agent read from the pull request.

## Read more

- `docs/architecture.md`: how Sift works and the decisions behind it
- `skills/sift-pr-triage/`: the triage skill and the format of its output
- `CLAUDE.md`: where things are, and the commands for working on the code
