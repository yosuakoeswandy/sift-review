# Deploying Sift for a team

`sift serve` is Sift as a server that a team signs in to with GitHub. It ships as one container image, is configured only by environment variables, and keeps all its state in one folder. This guide is for any host. `docs/deploy-azure.md` and `docs/deploy-aws.md` are the same on Azure and on AWS, as commands to paste.

How it works is in `docs/architecture.md`, sections 7 and 13.

## What you are setting up

```
people's browsers ──HTTPS──▶ your proxy ──HTTP──▶ sift (one container) ──▶ /data (a disk)
                                                    │
                                                    ├──▶ github.com, api.github.com
                                                    └──▶ api.anthropic.com (or, with copilot-sdk,
                                                         GitHub's Copilot hosts)
```

- **One container, one copy.** Sift keeps a SQLite database and runs one triage at a time. Do not run two copies on the same data.
- **A GitHub App** of your own, which people sign in through. Each person acts with their own GitHub token.
- **An Anthropic API key**, which pays for triage runs. Sift calls the model with it from its own process; no agent tool is started. Or, with `SIFT_AGENT_PROVIDER=copilot-sdk`, **Copilot of the organization** each repository belongs to (see "Copilot instead of an API key" below).

## What the host must provide

| Need | Why | How to check |
|---|---|---|
| Linux, x86-64 or arm64, with a container runtime | The image. No added capability, no `--privileged`, no root in the container | `docker version` |
| A disk that behaves like a local one for `/data` | SQLite's locking fails on a network file share (SMB, NFS, Azure Files, EFS). A Docker volume or a folder of a mounted disk is right. Not a folder of a Mac shared into Docker Desktop | |
| HTTPS in front, forwarding to port 7438 with the `Host` header unchanged | The sign-in cookie is only sent over HTTPS, and Sift answers only at the host of `SIFT_PUBLIC_URL` | |
| Outbound HTTPS to `github.com`, `api.github.com` and `api.anthropic.com` | Sign-in, pull requests, clones, the model. With `copilot-sdk`, GitHub's Copilot hosts in place of `api.anthropic.com` | |
| 2 CPUs, 4 GB of memory, 20 GB of disk or more | Building the image needs the memory; clones are partial and only the last ten runs' folders are kept | |

Any current Linux with Docker fits, such as Ubuntu 24.04 or Debian 13. Kubernetes fits with one replica and a disk volume (ReadWriteOnce). A container service whose only persistent storage is a file share does not fit.

## Steps

### 1. Build the image

On the host, or anywhere that can push to it:

```
git clone https://github.com/yosuakoeswandy/sift-review.git
cd sift-review
docker build -t sift .
```

The image holds Node, git and Sift, and no agent tool. It runs as a user that is not root.

### 2. Create the GitHub App

On a machine with Node 24 and pnpm (your own is fine), in a clone of the repository:

```
pnpm install
pnpm github-app --url https://sift.example.com --org your-organization
```

Use the address people will open. A page on localhost shows one button; GitHub creates the App with the permissions Sift needs (Metadata read, Pull requests read and write, Contents read, Checks read, Commit statuses read; no webhook; with `--copilot`, also Copilot Requests read), and the script writes the App's id, client id, client secret and private key, with a new encryption key, to `local/sift.env`, readable by you only.

Create the App on an organization (`--org`): an organization's private App lets its members sign in, while a private App on a personal account lets only its owner sign in.

Then install the App on the repositories Sift should see: on the App's page on GitHub, "Install App". People see, through Sift, the private repositories the App is installed on that they can read, and public repositories.

### 3. Fill in the settings

Copy `local/sift.env` to the host as `sift.env`, readable by you only (`chmod 600`), and fill in:

```
SIFT_PUBLIC_URL=https://sift.example.com
SIFT_ALLOWED_ORGS=your-organization
ANTHROPIC_API_KEY=sk-ant-…
```

`SIFT_ALLOWED_ORGS` lets in everybody the App's installation on that organization reaches; `SIFT_ALLOWED_USERS` lists GitHub logins. One of the two is required. Every setting is in the table below.

Keep a copy of this file somewhere safe. `SIFT_ENCRYPTION_KEY` encrypts the sign-ins in the database: with another key, everybody signs in again.

### 4. Start it

```
docker volume create sift-data
docker run -d --name sift --restart unless-stopped \
  -p 127.0.0.1:7438:7438 -v sift-data:/data --env-file sift.env sift
docker logs sift
```

Publishing the port on `127.0.0.1` keeps it reachable only through the proxy on the same host. The first log line is `sift.started`, with `"provider":"claude-api"`. If Sift does not start, it prints one sentence for each setting that is missing or wrong.

### 5. Put HTTPS in front

Any reverse proxy or load balancer that ends TLS and forwards to `127.0.0.1:7438`, leaving the `Host` header as it is. `GET /api/health` answers `200` for any `Host`, for a health probe. Sift's answers are small, except diffs; no special timeouts are needed, and there are no WebSockets.

With Caddy on the same host, the whole configuration is:

```
sift.example.com {
    reverse_proxy 127.0.0.1:7438
}
```

### 6. Sign in

Open the address. Sign in with GitHub. The inbox shows the open pull requests that involve you in the repositories the App is installed on. Open one: its triage starts, and the page follows the run. Settings shows what the deployment set and what was spent.

## Every setting

A missing or wrong variable stops the start with a sentence that names it. `docker run --rm sift serve --help` prints this list.

| Variable | Default | |
|---|---|---|
| `SIFT_PUBLIC_URL` | `http://localhost:<port>` | The address people open: `https://`, or `http://` on a loopback address |
| `SIFT_GITHUB_APP_ID` | required | The App's id |
| `SIFT_GITHUB_APP_CLIENT_ID` | required | |
| `SIFT_GITHUB_APP_CLIENT_SECRET` | required | |
| `SIFT_GITHUB_APP_PRIVATE_KEY` | required | The App's private key (PEM; line breaks may be written `\n`), or name a file in `SIFT_GITHUB_APP_PRIVATE_KEY_FILE` |
| `SIFT_ENCRYPTION_KEY` | required | 32 random bytes (`openssl rand -base64 32`) that encrypt the tokens Sift stores |
| `SIFT_ALLOWED_USERS` | | GitHub logins that may sign in, separated by commas |
| `SIFT_ALLOWED_ORGS` | | Organizations whose people may sign in. One of the two lists is required |
| `ANTHROPIC_API_KEY` | required with `claude-api` | Pays for triage runs |
| `SIFT_AGENT_PROVIDER` | `claude-api` | `claude-api`: Sift calls the Anthropic API itself and starts no agent tool. `copilot-sdk`: GitHub Copilot through its SDK, billed to each repository's organization (below); untested with an organization. `claude` and `copilot` are refused: they start an agent tool, which only the local `sift` does |
| `SIFT_AGENT_MODEL` | `claude-haiku-5-5`; `claude-haiku-5.5` with `copilot-sdk` | The model each run uses. With `copilot-sdk`, `auto` lets Copilot choose |
| `SIFT_AGENT_EFFORT` | `medium` | How hard the model thinks: `low`, `medium` or `high`. Left unset for a model that takes none |
| `SIFT_TRIAGE_AUTO` | `false` | Triage the pull requests that request someone's review after their inbox refreshes. Each person can turn it off for themselves |
| `SIFT_TRIAGE_TIMEOUT_MINUTES` | `20` | A run is stopped after this long; at most 60 with `copilot-sdk`, the hour its token for the run lasts |
| `SIFT_LIMIT_RUNS_PER_DAY` | `200` | Runs a day for everybody together; `0` for no limit |
| `SIFT_LIMIT_RUNS_PER_PERSON_PER_DAY` | `50` | Runs a day that one person may cause; `0` for no limit |
| `SIFT_LIMIT_USD_PER_DAY` | `20` | Dollars a day for runs, by the cost Sift computes for each; `0` for no limit |
| `SIFT_SYNC_INTERVAL_MINUTES` | `3` | Minutes between inbox refreshes; `0` for none |
| `SIFT_DATA_DIR` | `/data` in the image | Database, clones and runs |
| `SIFT_PORT` | `7438` | |
| `SIFT_LISTEN_ADDRESS` | `0.0.0.0` in the image | |

`SIFT_RUN_BOUNDARY`, a setting of earlier versions, is ignored; the log says so in one line. Remove it.

## What it costs, and the limits

Every run is a charge on the API key's account. A small pull request costs about $0.01 to $0.02 on Claude Haiku 5.5, and 25 to 35 times that on Claude Opus 5.5; a large one costs more.

A day is a day of UTC. When a limit is reached, Sift starts no more runs until the day ends: someone who asks for a run is told which limit and when it ends, and opening a pull request starts none. Automatic runs stop earlier, at 80% of each limit, so the rest of the day goes to the runs people ask for. A run that has started is not stopped by a limit; the time limit of a run bounds it.

The money limit counts the cost Sift computes for each run from the API's own token counts at list prices. A run that is stopped mid-way counts what its finished requests cost. Settings shows the day's and the month's runs and cost, the limits, and how many runs each person caused, without repository names or titles. The bill itself is in the Claude Console.

Set a spending limit on the key's workspace in the Claude Console as well: it holds whatever Sift does.

## Copilot instead of an API key

With `SIFT_AGENT_PROVIDER=copilot-sdk`, each run is paid for by the Copilot of the organization that owns the repository, through Sift's GitHub App. No Anthropic API key is needed. This has not yet been run against an organization; it follows GitHub's documentation.

1. Create the App with `--copilot`: `pnpm github-app --url https://sift.example.com --org your-organization --copilot`. It also asks for the organization permission "Copilot Requests: read", and writes `SIFT_AGENT_PROVIDER=copilot-sdk` to the file. An existing App can be given that permission on its settings page; each organization then accepts the change.
2. In each organization's Copilot policies, allow Copilot requests from GitHub App installations, and install the App on the organization. An installation on a personal account cannot pay.
3. Start Sift as above. Each run gets a new installation token with only that permission.

Sift starts GitHub's Copilot runtime for each run, set to offer its model only Sift's functions; the runtime refuses any other tool. That setting is GitHub's, not Sift's code. Check it on the host, as CI does on every change:

```
docker run --rm --entrypoint node sift /app/scripts/copilot-sdk/check.ts
```

It ends with `… checks, 0 wrong`. Run it again after an update.

The cost of a run is computed from the AI credits Copilot reports, at $0.01 a credit, and counts toward `SIFT_LIMIT_USD_PER_DAY`. When Copilot does not report all of a run's credits, its cost is unknown and the log says so (`run.cost_unknown`). GitHub has no budget for one App or installation: set the organization's Copilot budget to stop at its limit.

## What keeps a run in its folders

A pull request is untrusted input to the model that reads it. On a server no agent tool is started: Sift calls the model's API from its own process, and all the model can do is ask for one of Sift's functions. They read the repository from git's objects at the pull request's commits, read the inputs Sift prepared for the run, and take the triage; none takes a command, an address or a path outside the repository. So the model cannot reach the database, another repository's clone, another run, Sift's environment or the network.

What this does not do: everything in the repository at those commits can reach the model. And a manipulated triage can still mislead a reader; it cannot approve or merge.

## Back up and restore

What cannot be made again is the database: triages and their diffs, answers, drafts, saved views, sign-ins. Clones are fetched again by the next run, and the folders of runs are logs.

Back up, while Sift runs:

```
docker exec sift sift backup - > sift-backup-$(date +%F).db
```

The file is one whole snapshot. Keep it like a secret: it holds diffs of private repositories and, encrypted, people's GitHub tokens.

Restore, into a data directory Sift is not running on:

```
docker stop sift
docker run --rm -i -v sift-data:/data sift restore - < sift-backup-2026-12-07.db
docker start sift
```

`restore` refuses a data directory that already has a database; `restore --replace -` replaces it, and refuses while Sift is running on it. Start Sift with the same `SIFT_ENCRYPTION_KEY` as the backup was made under, or everybody signs in again. To move to a new host: set it up with the same `sift.env`, restore into its empty volume, start it.

## Update

```
cd sift-review && git pull
docker build -t sift .
docker stop -t 30 sift && docker rm sift
docker run -d --name sift --restart unless-stopped \
  -p 127.0.0.1:7438:7438 -v sift-data:/data --env-file sift.env sift
```

Take a backup first. Sift applies any new database migrations when it starts. When it is stopped, a run in progress is stopped with it and marked as interrupted, with a sentence that says so; open its pull request and run it again. Queued runs start after the restart. People stay signed in.


## Logs and health

`docker logs sift` has one JSON line per event: start and stop, sign-ins, inbox refreshes, each run's queueing, phases and end with its tokens and cost, runs refused by a limit, failed requests. No code, token or key is logged. `GET /api/health` answers `200` when the database opens; the image's own health check asks it every 30 seconds.

## Remove everything

```
docker stop sift && docker rm sift
docker volume rm sift-data
docker rmi sift
```

The volume holds the database, clones of the repositories and the last runs' folders. Then delete `sift.env` and your backups, delete the GitHub App (its settings page, "Advanced", "Delete GitHub App"), which also ends every sign-in, and revoke the API key in the Claude Console.

## When it does not start

| It says | Do |
|---|---|
| `… is not set` or `… must be …` | Fix that variable in `sift.env` |
| `SIFT_AGENT_PROVIDER=claude is not offered by sift serve …` | Remove `SIFT_AGENT_PROVIDER`, or set it to `claude-api` |
| `SIFT_AGENT_PROVIDER=copilot is not offered by sift serve …` | Set it to `copilot-sdk` |
| `database is locked`, or it stops at once on a new volume | `/data` is on a file share. Use a disk |
| `Port 7438 is already in use` | Another Sift is running, or set `SIFT_PORT` |
