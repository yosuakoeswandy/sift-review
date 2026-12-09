# Sift

A pull request review tool that helps reviewers spend attention where it matters: how risky a change is, which files to read closely, which decisions a person should confirm, and a walkthrough of the diff in reading order.

Sift runs on your own machine, or as a server that a team signs in to. On your machine it reads pull requests with your GitHub login, and a coding agent you are already signed in to (Claude Code, or the GitHub Copilot CLI) writes the triage. What Sift writes to GitHub is what you do there as a reviewer: comments, replies, resolving threads, your review and the Viewed mark of a file you tick.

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

Without a coding agent, Sift can call the Anthropic API itself: set `"provider": "claude-api"` under `agent` in `~/.sift/config.json`, or pass `--provider claude-api` to `sift triage`, with an API key in `ANTHROPIC_API_KEY`. Each run is then charged to that key. No agent tool is started: the model can only call Sift's own functions, which read the repository at the pull request's commit and take the finished triage.

## Run it as a server

`sift serve` runs the same app as a server that a team signs in to with GitHub, in a container, configured only by environment variables. Each person signs in through Sift's GitHub App and acts with their own token: GitHub decides what they can see, and their comments and reviews are theirs. Triage runs are paid for with the deployment's Anthropic API key. It opens no browser and reads or writes no `config.json`.

### The GitHub App

Sift needs a GitHub App of its own. `pnpm github-app --url https://sift.example.com` (add `--org <organization>` to make it belong to an organization) opens a page on localhost with one button: GitHub creates the App with the permissions below, and the script writes its id, client secret and private key, with a new encryption key, to `local/sift.env`, readable by you only. Then install the App on the repositories Sift should see.

A private App on a personal account lets only its owner sign in. For a team, create it on an organization with `--org`: an organization's private App lets its members sign in.

| Permission | Level | For |
|---|---|---|
| Metadata | read | Everything |
| Pull requests | read and write | Reading pull requests, reviews and threads; comments, replies, reviews, the Viewed mark |
| Contents | read | Commits, the diff, Sift's own clone for a triage run |
| Checks | read | Check runs |
| Commit statuses | read | Commit statuses |

Resolving a review thread needs Contents: write, which would also let the App push code, so the App does not ask for it: on a shared Sift, a thread has "Resolve on GitHub" instead of Resolve. A missing permission shows on the page as the App's, not the person's.

A person sees, through the App, the private repositories the App is installed on that they can read, and every public repository. Private repositories elsewhere, even their own, are invisible: their pull requests are not in the inbox, and a link to one is "not found". The account menu names the accounts the App is installed on and links to installing it on more.

### Start it

```
docker build -t sift .
docker volume create sift-data
docker run -d --name sift -p 7438:7438 -v sift-data:/data --env-file local/sift.env sift
```

Put HTTPS in front of it (a reverse proxy or a load balancer) and set `SIFT_PUBLIC_URL` to the address people open: the session cookie is only sent over HTTPS. `http://localhost:<port>` works too, for trying it on one machine. The image runs as a user that is not root, keeps all its data in the `/data` volume, has a health check on `/api/health`, and stops a running triage when the container stops. It prints one JSON line per event, without code, tokens or keys. On a Mac, use a Docker volume for `/data`, not a folder of the Mac.

**`docs/deploy.md` is the whole guide**: what the host must provide, every step, backup and restore, updating, and removing everything. `docs/deploy-azure.md` and `docs/deploy-aws.md` are the same on Azure and on AWS, as commands to paste.

With the default provider, each run's agent is started inside a boundary of the Linux kernel (Landlock and a seccomp filter): it reaches the run's folders and nothing else on the disk, and on the network only the port numbers of Sift's own tools and of the proxy that adds the API key, even if a pull request talks it into trying. That needs Linux 6.12 or newer, and Sift does not start on a host that cannot set it up. `docker run --rm --entrypoint node sift /app/scripts/boundary/attempts.ts shell` tries about forty ways out on the host it runs on.

| Variable | Default | |
|---|---|---|
| `SIFT_GITHUB_APP_ID` | required | The App's id |
| `SIFT_GITHUB_APP_CLIENT_ID` | required | |
| `SIFT_GITHUB_APP_CLIENT_SECRET` | required | |
| `SIFT_GITHUB_APP_PRIVATE_KEY` | required | The App's private key (PEM; line breaks may be written `\n`), or name a file in `SIFT_GITHUB_APP_PRIVATE_KEY_FILE` |
| `SIFT_ENCRYPTION_KEY` | required | 32 random bytes (`openssl rand -base64 32`) that encrypt the tokens Sift stores |
| `SIFT_ALLOWED_USERS` | | GitHub logins that may sign in, separated by commas |
| `SIFT_ALLOWED_ORGS` | | Organizations whose people may sign in: someone the App's installation on that organization reaches. One of the two lists is required |
| `ANTHROPIC_API_KEY` | required with `claude` and `claude-api` | Pays for triage runs. The agent tool never sees it (see `docs/architecture.md`) |
| `SIFT_PUBLIC_URL` | `http://localhost:<port>` | The address people open: `https://`, or `http://` on a loopback address |
| `SIFT_DATA_DIR` | `/data` in the image | Database, clones and runs |
| `SIFT_PORT` | `7438` | |
| `SIFT_LISTEN_ADDRESS` | `0.0.0.0` in the image, else `127.0.0.1` | |
| `SIFT_AGENT_PROVIDER` | `claude` | `claude-api`: no agent tool; Sift calls the Anthropic API itself and the model can only call Sift's own functions, so no boundary is set up or needed. `copilot`: the Copilot CLI billed to the repository's organization through the App (untested, see below) |
| `SIFT_AGENT_MODEL` | `claude-haiku-5-5` | |
| `SIFT_TRIAGE_AUTO` | `false` | Triage the pull requests that request someone's review after their inbox refreshes. Each person can turn it off for themselves on the settings page |
| `SIFT_TRIAGE_TIMEOUT_MINUTES` | `20` | |
| `SIFT_LIMIT_RUNS_PER_DAY` | `200` | Runs a day (UTC) for everybody together; `0` for no limit |
| `SIFT_LIMIT_RUNS_PER_PERSON_PER_DAY` | `50` | Runs a day that one person may cause; `0` for no limit |
| `SIFT_LIMIT_USD_PER_DAY` | `20` | Dollars a day for runs, by the costs the agent tool reports; `0` for no limit |
| `SIFT_RUN_BOUNDARY` | `landlock` | Not used with `claude-api`. `none` runs without the boundary; accepted only with a loopback `SIFT_PUBLIC_URL` and a loopback `SIFT_LISTEN_ADDRESS` (or `0.0.0.0` inside the image), for trying Sift on one machine such as a Mac |
| `SIFT_SYNC_INTERVAL_MINUTES` | `3` | `0` for no background refresh. Only the inboxes of people who used Sift in the last half hour are refreshed |

A missing or wrong variable stops the start with a sentence that names it; `sift serve --help` lists them all. `docker run … sift serve --sample` serves the made-up sample without sign-in, a token or a key; it stays on the loopback address.

With an API key, each run is a real charge on the key's organization: about $0.01 to $0.02 for a small pull request on Claude Haiku 5.5, and 25 to 35 times that on Claude Opus 5.5. At a limit Sift starts no more runs until the day ends and says so to whoever asks; automatic runs stop earlier, at 80% of a limit. The settings page shows what was spent today and this month and how many runs each person caused.

`docker exec sift sift backup - > sift-backup.db` copies the database to one file while Sift runs, and `docker run --rm -i -v sift-data:/data sift restore - < sift-backup.db` puts it into a volume Sift is not running on.

### What Sift stores about a person

Their GitHub login and avatar address; per sign-in, their GitHub token and the token that renews it, encrypted with `SIFT_ENCRYPTION_KEY`, and a hash of the session cookie; their inbox, saved views and filters, added repositories, personal settings, decision answers, viewed walkthrough steps, pending review comments and last reviewed commit. A person not on the list is turned away and nothing about them is kept. Sift has no way yet to remove one person's data on request.

## Known limitations

- Sift runs on macOS, or on Linux as the container image (`sift serve`). It does not start on Windows.
- The triage agent has no shell, only file tools and Sift's own tools, kept to the run's folders by Claude Code's permission rules and Sift's checks. Locally that is not an operating-system sandbox; `sift serve` adds one. With `claude-api` there is no agent tool and nothing to sandbox.
- `sift serve` with an agent tool needs a Linux host with kernel 6.12 or newer. On a Mac, with Docker Desktop or without a container, the boundary may be missing: `SIFT_RUN_BOUNDARY=none` starts it for trying on one machine. With `SIFT_AGENT_PROVIDER=claude-api` it needs neither.
- The `claude-api` provider works with the models Sift has list prices for (`packages/agent/src/prices.ts`), because it computes each run's cost itself.
- The Copilot provider has never run against the real tool, locally or billed to an organization.

### Help test the Copilot provider

If you have a Copilot licence and the Copilot CLI signed in:

```
pnpm sift triage <owner/name#number> --provider copilot
```

Then open an issue with what it printed and the files in `~/.sift/runs/<run id>/log`. Check them first: the log holds what the agent read from the pull request.

A shared Sift runs the Copilot CLI with an installation token of its GitHub App on the repository's organization, which GitHub documents for the Copilot SDK and not for the CLI. If your organization has Copilot Business or Enterprise, run this twice, once with your own fine-grained token that has the "Copilot Requests" permission, and once with an installation token (`ghs_…`) of an App installed on the organization with the organization permission "Copilot Requests: Read-only":

```
COPILOT_GITHUB_TOKEN=<token> copilot -p 'Reply with the single word OK.' -s --no-ask-user --output-format=json
```

Then open an issue with the exit code and the output of each, and whether the second was refused and with what words.

## Read more

- `docs/architecture.md`: how Sift works and the decisions behind it
- `docs/deploy.md`, `docs/deploy-azure.md` and `docs/deploy-aws.md`: deploying Sift for a team
- `skills/sift-pr-triage/`: the triage skill and the format of its output
- `CLAUDE.md`: where things are, and the commands for working on the code
