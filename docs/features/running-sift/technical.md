# Running Sift locally: technical

How the `sift` command starts, where it keeps its state, and how it protects a server that runs on a person's laptop. Detail: `docs/architecture.md` sections 2, 6 and 12.

## One process

`apps/cli/bin/sift.js` dispatches to `apps/cli/src/main.ts`, which parses the subcommand: no subcommand starts the local app (`start.ts`), `triage` runs one triage from the terminal (`triage-command.ts`), `serve` starts server mode (`serve.ts`), `backup` and `restore` copy the database (`backup.ts`).

The local app is one Node process. It runs the TypeScript source directly with Node 24's type stripping; only the web app is built, into `apps/web/dist`, which the server serves as static files (`static.ts`). The same process holds:

- the Hono server (`server.ts`, `api.ts`),
- the inbox sync loop ([inbox](../inbox/technical.md)),
- the triage queue and its single worker ([triage runs](../triage-runs/technical.md)),
- the SQLite database, opened once and migrated at start (`db/open.ts`, `apps/cli/drizzle`).

## Settings

`config.ts` reads `<data dir>/config.json`. On first run Sift writes it with defaults and never rewrites it, so a person's edits are safe. Unknown keys are kept, so a file written by a newer Sift still loads; a value Sift cannot use stops the start with the key and the problem. `sift serve` builds the same `Config` from environment variables instead and writes no file ([team server](../team-server/technical.md)).

The data directory is `--data-dir`, else `SIFT_DATA_DIR`, else `~/.sift` (`paths.ts`). It is created readable by its owner only, because it holds private code:

| Path | Holds |
|---|---|
| `config.json` | Settings |
| `sift.db` | The database |
| `repos/<owner>/<name>/.git` | Sift's own bare, partial clone of each repository it triages |
| `runs/<run id>/` | A run's inputs, output and logs; the last ten are kept |

## The GitHub token

Locally the token comes from `gh auth token` for github.com, else `GITHUB_TOKEN`, in that order so that a token left in the shell does not quietly show another account. It is looked up again once a minute, so signing in or switching accounts needs no restart, and it is never stored. All GitHub access goes through `packages/github`, behind one `GitHubAccess` interface (`github-access.ts`) that server mode implements differently.

## Sample mode

`--sample` replaces GitHub with a stand-in (`sample-github.ts`, `sample.ts`, `sample-unusual.ts`) that serves the made-up pull request in `fixtures/` in several states, with its stored triage. Data goes to a temporary folder. No triage run starts. The end-to-end tests run against it.

## A server on a laptop

A web server on localhost can be reached by any page the person visits. Sift defends against that:

- It listens on the loopback address only and refuses a request whose `Host` header is not localhost, which blocks DNS rebinding.
- Requests that change something are refused when another website sent them.
- Every response carries a Content-Security-Policy that allows scripts, images, fonts and data from Sift only, and no frames. The page makes no request to any other host; avatars are shown as initials for that reason.

## Platform

Sift is run and tested on macOS; its automated tests also run on Linux, and the container image is Linux. It refuses to start on Windows (`platform.ts`). The agent tool runs without an operating-system sandbox on every platform; [triage runs](../triage-runs/technical.md) explains what keeps it in its folders instead.
