# Sift for a team: technical

`sift serve` is the same process, API and web app as the local `sift`, with the parts that assume one person on one machine replaced. Detail: `docs/architecture.md` section 13; deployment in `docs/deploy.md`.

## What changes from local mode

| Concern | Local `sift` | `sift serve` |
|---|---|---|
| Settings | `config.json` | Environment variables only, into the same `Config` (`config.ts`); nothing written |
| Identity | `gh` token on the machine | GitHub App sign-in, a session cookie per person |
| GitHub access | One `GitHubAccess` for the token | One per signed-in person (`auth/access.ts`, `people.ts`) |
| Who may see a repository | GitHub, through the one token | GitHub, asked per person and checked on every repository route |
| Triage provider | Any, default `claude` | `claude-api` (default) or `copilot-sdk`; agent tools refused |
| Triage | Per person | One per head commit, shared |
| Spending | The person's own subscription | Daily limits on runs and money |
| Listening | Loopback only, Host must be localhost | `SIFT_LISTEN_ADDRESS`; Host must be localhost or the host of `SIFT_PUBLIC_URL` |
| Logs | Console | One JSON line per event on standard output, without code, tokens or keys |

`serve.ts` reads and checks every variable before starting; a missing or wrong one stops the start with a sentence that names it, never with a secret's value. `sift serve --sample` needs no variable and stays on loopback.

## Sign-in

| Part | Where |
|---|---|
| The App: JWT, installation tokens | `apps/cli/src/auth/github-app.ts` |
| Web flow, allow lists | `auth/sign-in.ts` |
| Sessions, renewal | `auth/sessions.ts` |
| Encryption of stored tokens | `auth/secrets.ts` |
| Creating the App | `pnpm github-app` |

- **Flow.** GitHub's web flow for a GitHub App, with a random `state` (also in a short-lived cookie) and PKCE. The callback trades the code for a user token pair and asks GitHub who the person is and which of the App's installations reach them.
- **Allow lists.** A person is let in when their login is in `SIFT_ALLOWED_USERS`, or an installation of the App on an organization in `SIFT_ALLOWED_ORGS` reaches them. That check needs no organization permission. It is repeated for every session in use (cached five minutes), so removal signs people out. A refused person's token is revoked and nothing about them is stored.
- **Session.** Cookie `__Host-sift-session` (HttpOnly, Secure, SameSite=Lax). The `sessions` row is found by the cookie's SHA-256. The GitHub token and refresh token are encrypted with AES-256-GCM under `SIFT_ENCRYPTION_KEY`, bound to the row.
- **Renewal.** User tokens last eight hours; a refresh token works once. So one refresh runs at a time per session, and the new pair is stored before use. When GitHub refuses the refresh, the API answers `401 signed-out` and the page goes to sign-in.

**Why a GitHub App and the person's own token.** GitHub decides what each person sees, and what they write is attributed to them. The App asks for the least it can: Metadata, Pull requests read and write, Contents read, Checks and Commit statuses read. It does not ask for Contents write, which resolving a thread needs but which would also let it push code; threads get "Resolve on GitHub" instead.

## Who may see what

- **One check, in one place.** Every route under `/api/repos/{owner}/{name}/` first asks GitHub, with this person's token, whether they can read the repository (cached two minutes per person). If not, the answer is `404`, the same as a repository that does not exist. This covers the pull request, its stored triage and diff, runs, answers, drafts, comments and every write.
- **Caches** of what GitHub said are per person. Stored triages and diffs are shared, behind the check.
- **The queue** shows other people's runs on repositories this person cannot read as "another run".
- **A run's log** is never served.

## Triage on a server

- **No agent tool.** `claude` and `copilot` are refused at start; the image contains neither. With `claude-api` or `copilot-sdk` the model can call only Sift's functions, so nothing of the operating system needs to surround a run and Sift starts on any Linux host. See [triage runs](../triage-runs/technical.md).
- **Whose token fetches.** A run asked for or opened by a person fetches with their token, or with an installation token of the App if their session ended meanwhile. Automatic runs use an installation token.
- **Copilot billing.** With `copilot-sdk` each run gets a fresh installation token on the repository's organization, with only "Copilot Requests: read", so the organization's Copilot pays.
- **Background refresh** only for people who used Sift in the last 30 minutes.

## Limits

`triage/limits.ts` enforces three limits per UTC day: runs for everybody, runs per person, and dollars. A run counts from when it is queued, unless it ended while being prepared (nothing was spent). Money is the sum of run costs computed by Sift ([triage runs](../triage-runs/technical.md)); a Copilot run with unknown cost counts as a run and is logged as `run.cost_unknown`.

- At a limit, asking answers `429` with a sentence naming the limit and its end; opening a page and automatic triage start nothing. A request for a head with an active run joins it.
- Costs are known only at the end of a run, so a waiting run whose turn comes after the money is spent fails with the limit's sentence instead of starting.
- Automatic runs stop at 80% of each limit.
- The limits bound what Sift starts. The real cap is the key's spending limit in the Claude Console, or the organization's Copilot budget.

## The image

The `Dockerfile` builds the web app and installs production dependencies (including the Copilot SDK's runtime for Linux). The run stage has Node 24, git and tini, no agent tool, runs as the `node` user, keeps all state in `/data`, checks health on `/api/health`, and passes `SIGTERM` to Sift, which stops a running run and marks it interrupted. `/data` must behave like a local disk: SQLite's locking fails on network file shares.
