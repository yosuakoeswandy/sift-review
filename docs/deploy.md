# Deploying Sift for a team

`sift serve` is Sift as a server that a team signs in to with GitHub. It ships as one container image, is configured only by environment variables, and keeps all its state in one folder. This guide is for any host. `docs/deploy-azure.md` and `docs/deploy-aws.md` are the same on Azure and on AWS, as commands to paste.

How it works is in `docs/architecture.md`, sections 7 and 13.

## What you are setting up

```
people's browsers ──HTTPS──▶ your proxy ──HTTP──▶ sift (one container) ──▶ /data (a disk)
                                                    │
                                                    ├──▶ github.com, api.github.com
                                                    └──▶ api.anthropic.com
```

- **One container, one copy.** Sift keeps a SQLite database and runs one triage at a time. Do not run two copies on the same data.
- **A GitHub App** of your own, which people sign in through. Each person acts with their own GitHub token.
- **An Anthropic API key**, which pays for triage runs. The agent tool never sees it.

## What the host must provide

| Need | Why | How to check |
|---|---|---|
| Linux, x86-64 or arm64, **kernel 6.12 or newer with Landlock enabled** | Each run's agent tool is put inside a boundary of the kernel (Landlock and a seccomp filter). Sift refuses to start without it. Not needed with `SIFT_AGENT_PROVIDER=claude-api`, which starts no agent tool | `uname -r`; `cat /sys/kernel/security/lsm` names `landlock` |
| A container runtime with a seccomp profile that allows Landlock's system calls | Docker's default profile does. No added capability, no `--privileged`, no root in the container | The check in step 5 |
| A disk that behaves like a local one for `/data` | SQLite's locking fails on a network file share (SMB, NFS, Azure Files, EFS). A Docker volume or a folder of a mounted disk is right. Not a folder of a Mac shared into Docker Desktop | |
| HTTPS in front, forwarding to port 7438 with the `Host` header unchanged | The sign-in cookie is only sent over HTTPS, and Sift answers only at the host of `SIFT_PUBLIC_URL` | |
| Outbound HTTPS to `github.com`, `api.github.com` and `api.anthropic.com` | Sign-in, pull requests, clones, the model | |
| 2 CPUs, 4 GB of memory, 20 GB of disk or more | Building the image needs the memory; clones are partial and only the last ten runs' folders are kept | |

Ubuntu 26.04 and Debian 13 fit. Ubuntu 24.04 fits where it runs a newer kernel than the 6.8 it was released with: its images on Azure and AWS do, and elsewhere its `linux-generic-hwe-24.04` package installs one. Ubuntu 22.04's kernel is too old. Step 5 tells for any host. Kubernetes fits with one replica and a disk volume (ReadWriteOnce), if the node's kernel does. A container service whose only persistent storage is a file share does not fit.

## Steps

### 1. Build the image

On the host, or anywhere that can push to it:

```
git clone https://github.com/yosuakoeswandy/sift-review.git
cd sift-review
docker build -t sift .
```

The image holds Node, git, Claude Code at the version whose restrictions were tested, and Sift. It runs as a user that is not root.

### 2. Create the GitHub App

On a machine with Node 24 and pnpm (your own is fine), in a clone of the repository:

```
pnpm install
pnpm github-app --url https://sift.example.com --org your-organization
```

Use the address people will open. A page on localhost shows one button; GitHub creates the App with the permissions Sift needs (Metadata read, Pull requests read and write, Contents read, Checks read, Commit statuses read; no webhook), and the script writes the App's id, client id, client secret and private key, with a new encryption key, to `local/sift.env`, readable by you only.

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

Publishing the port on `127.0.0.1` keeps it reachable only through the proxy on the same host. The first log line is `sift.started`, with `"boundary":"landlock"`. If Sift does not start, it prints one sentence for each setting that is missing or wrong, or says what the host lacks for the boundary.

### 5. Check the boundary on this host

```
docker run --rm --entrypoint node sift /app/scripts/boundary/attempts.ts shell
```

This makes about forty attempts to get out of a run (the database, another repository's clone, other runs, Sift's own environment and memory, the network, signals), first without the boundary to show what would be reached, then inside it, with none of Sift's other checks. It ends with `… attempts refused, 0 wrong` and exit code 0. Anything else means this host does not hold a run: do not let people in.

With the key in your shell, the same attempts go through the real agent tool, with Sift's checks on (a few cents):

```
docker run --rm -e ANTHROPIC_API_KEY --entrypoint node sift /app/scripts/boundary/attempts.ts agent
```

### 6. Put HTTPS in front

Any reverse proxy or load balancer that ends TLS and forwards to `127.0.0.1:7438`, leaving the `Host` header as it is. `GET /api/health` answers `200` for any `Host`, for a health probe. Sift's answers are small, except diffs; no special timeouts are needed, and there are no WebSockets.

With Caddy on the same host, the whole configuration is:

```
sift.example.com {
    reverse_proxy 127.0.0.1:7438
}
```

### 7. Sign in

Open the address. Sign in with GitHub. The inbox shows the open pull requests that involve you in the repositories the App is installed on. Open one: its triage starts, and the page follows the run. Settings shows what the deployment set, what surrounds a run, and what was spent.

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
| `ANTHROPIC_API_KEY` | required with `claude` and `claude-api` | Pays for triage runs |
| `SIFT_AGENT_PROVIDER` | `claude` | `claude-api`: Sift calls the Anthropic API itself and starts no agent tool. The model can only call Sift's own functions, so Sift then sets up no boundary and does not need the kernel named above; the first log line says `"boundary":"no-tool"`. `copilot`: the Copilot CLI billed to the repository's organization through the App. Untested |
| `SIFT_AGENT_MODEL` | `claude-haiku-5-5` | The model each run uses |
| `SIFT_TRIAGE_AUTO` | `false` | Triage the pull requests that request someone's review after their inbox refreshes. Each person can turn it off for themselves |
| `SIFT_TRIAGE_TIMEOUT_MINUTES` | `20` | A run is stopped after this long |
| `SIFT_LIMIT_RUNS_PER_DAY` | `200` | Runs a day for everybody together; `0` for no limit |
| `SIFT_LIMIT_RUNS_PER_PERSON_PER_DAY` | `50` | Runs a day that one person may cause; `0` for no limit |
| `SIFT_LIMIT_USD_PER_DAY` | `20` | Dollars a day for runs, by the costs the agent tool reports; `0` for no limit |
| `SIFT_RUN_BOUNDARY` | `landlock` | Not used with `claude-api`. `none` starts runs without the boundary of the kernel. Accepted only when `SIFT_PUBLIC_URL` and `SIFT_LISTEN_ADDRESS` are loopback addresses (inside the image, `0.0.0.0` with the port published on the host's loopback address): for trying Sift on one machine |
| `SIFT_SYNC_INTERVAL_MINUTES` | `3` | Minutes between inbox refreshes; `0` for none |
| `SIFT_DATA_DIR` | `/data` in the image | Database, clones and runs |
| `SIFT_PORT` | `7438` | |
| `SIFT_LISTEN_ADDRESS` | `0.0.0.0` in the image | |

## What it costs, and the limits

Every run is a charge on the API key's account. A small pull request costs about $0.01 to $0.02 on Claude Haiku 5.5, and 25 to 35 times that on Claude Opus 5.5; a large one costs more.

A day is a day of UTC. When a limit is reached, Sift starts no more runs until the day ends: someone who asks for a run is told which limit and when it ends, and opening a pull request starts none. Automatic runs stop earlier, at 80% of each limit, so the rest of the day goes to the runs people ask for. A run that has started is not stopped by a limit; the time limit of a run bounds it.

The money limit counts what the agent tool reports for each run, which matches the API's own token counts at list prices. A run that is stopped mid-way reports no cost: it counts as a run, and its cost is missing from the sum. Settings shows the day's and the month's runs and cost, the limits, and how many runs each person caused, without repository names or titles. The bill itself is in the Claude Console.

Set a spending limit on the key's workspace in the Claude Console as well: it holds whatever Sift does.

## What keeps a run in its folders

A pull request is untrusted input to the agent that reads it. On a server the agent tool is started inside a boundary of the kernel, set up by a small launcher in the image before the tool starts. Inside it, the tool and everything it starts can read the checkout and the run's inputs, write its one output file and its own files, and open TCP connections to two ports of Sift (its tools and the proxy that adds the API key), and nothing else: not the database, not another repository's clone, not another run, not Sift's environment or memory, not the network. Sift's own checks (no shell, a hook on every file tool call, checked tool arguments) stay on as well. The tool's own files, among them session transcripts that hold the code it read, are in the run's folder and are deleted when the run ends.

What this does not do: Landlock rules name ports, not hosts, so a run could reach those two port numbers on another machine if one listened there. Everything in the checkout reaches the model. And a manipulated triage can still mislead a reader; it cannot approve or merge.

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

After a kernel or Docker update, and after an update that changes the Claude Code version, run step 5 again.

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
| `This host cannot set up the boundary around a run: this kernel has no Landlock …` | Enable Landlock (`lsm=` in the kernel's boot parameters), or use a kernel that has it |
| `… this kernel's Landlock is older than ABI 6 (Linux 6.12) …` | Update the kernel to 6.12 or newer |
| `… the kernel refused Landlock (a seccomp profile may be blocking its system calls)` | Run the container with Docker's default seccomp profile, or one that allows `landlock_create_ruleset`, `landlock_add_rule` and `landlock_restrict_self` |
| `database is locked`, or it stops at once on a new volume | `/data` is on a file share. Use a disk |
| `Port 7438 is already in use` | Another Sift is running, or set `SIFT_PORT` |
