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

## Run it as a server

`sift serve` runs the same app as a server for one person, in a container, configured only by environment variables. It reads and writes GitHub with `GITHUB_TOKEN`, and pays for triage runs with an Anthropic API key in `ANTHROPIC_API_KEY`. It opens no browser and reads or writes no `config.json`.

```
docker build -t sift .
docker volume create sift-data
docker run -d --name sift -p 127.0.0.1:7438:7438 -v sift-data:/data \
  -e GITHUB_TOKEN -e ANTHROPIC_API_KEY sift
```

Then open http://localhost:7438. The image runs as a user that is not root, keeps all its data in the `/data` volume, has a health check on `/api/health`, and stops a running triage when the container stops. It prints one JSON line per event, without code, tokens or keys.

**Server mode has no sign-in.** Whoever can open the page acts with the token in `GITHUB_TOKEN`. So Sift refuses to start when `SIFT_PUBLIC_URL` is not a loopback address, or when it would listen on every address (`0.0.0.0`) outside its container image. Inside the image it must listen on every address of the container, and the `Host` check does not stop another machine that reaches the port, since any client can send `Host: localhost`: the real protection is to publish the port on `127.0.0.1` only, as above, and reach it from another machine through an SSH tunnel (`ssh -L 7438:localhost:7438 host`), never through a public address. On a Mac, use a Docker volume for `/data`, not a folder of the Mac.

| Variable | Default | |
|---|---|---|
| `GITHUB_TOKEN` | required | The GitHub token Sift acts with |
| `ANTHROPIC_API_KEY` | required | Pays for triage runs. The agent tool never sees it (see `docs/architecture.md`) |
| `SIFT_DATA_DIR` | `/data` in the image | Database, clones and runs |
| `SIFT_PORT` | `7438` | |
| `SIFT_LISTEN_ADDRESS` | `0.0.0.0` in the image, else `127.0.0.1` | A loopback address; `0.0.0.0` or `::` only with `SIFT_CONTAINER=1`, which the image sets |
| `SIFT_PUBLIC_URL` | `http://localhost:<port>` | The address people open; must be a loopback address |
| `SIFT_AGENT_PROVIDER` | `claude` | Only `claude`: the Copilot CLI would run on one person's own login |
| `SIFT_AGENT_MODEL` | `claude-haiku-5-5` | |
| `SIFT_TRIAGE_AUTO` | `false` | Triage every pull request that requests your review |
| `SIFT_TRIAGE_TIMEOUT_MINUTES` | `20` | |
| `SIFT_SYNC_INTERVAL_MINUTES` | `3` | `0` for no background refresh |

A missing or wrong variable stops the start with a sentence that names it; `sift serve --help` lists them all. `docker run … sift serve --sample` serves the made-up sample without a token or a key.

With an API key, each run is a real charge on the key's organization: about $0.01 to $0.02 for a small pull request on Claude Haiku 5.5, and 25 to 35 times that on Claude Opus 5.5.

## Known limitations

- Sift runs on macOS, or on Linux as the container image (`sift serve`). It does not start on Windows.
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
