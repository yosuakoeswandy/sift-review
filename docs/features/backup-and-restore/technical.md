# Backup, restore and update: technical

Sift's state is one SQLite file, so backup is one consistent copy of it. Code: `apps/cli/src/backup.ts`. Detail: `docs/architecture.md` section 13, "Backup, restore and update".

## What needs backing up

| Path in the data directory | Back up? | Why |
|---|---|---|
| `sift.db` | Yes | Answers, drafts, marks, views, preferences, stored triages and diffs, run history, sessions. Not reproducible |
| `repos/` | No | Sift's clones; the next run fetches again |
| `runs/` | No | Logs of the last ten runs |
| `config.json` | Locally, if edited | Settings. A server has none |

## Backup

`sift backup <file>` runs SQLite's `VACUUM INTO` in one read transaction. It is safe while Sift runs (SQLite's write-ahead log lets readers and the writer proceed together) and produces a compact, whole database rather than a copy of a file mid-write. `-` writes to standard output, which is how a backup leaves a container without a shared folder.

## Restore

`sift restore <file>`:

1. Checks the file is a whole SQLite database that has Sift's migrations table.
2. Refuses a data directory that already has a database, unless `--replace`.
3. With `--replace`, refuses while another process has that database open.
4. Copies the backup into the data directory under a temporary name, removes the old database's `-wal` and `-shm` files, and renames the copy into place, so a failed copy never leaves half a database. Migrations run on the next start, so a backup from an older Sift restores into a newer one.

`sift backup` likewise refuses to overwrite an existing file, and removes a partial file when the copy fails.

Sessions in the database hold tokens encrypted with `SIFT_ENCRYPTION_KEY` and bound to their row. Under a different key they cannot be decrypted, and the affected people sign in again; nothing else depends on the key.

## Update

Migrations live in `apps/cli/drizzle`, generated from `apps/cli/src/db/schema.ts` with `pnpm --filter @sift/cli db:generate`, and run at start. An update is a new version (or image) on the same data directory.

On `SIGINT` or `SIGTERM` Sift kills the running agent's process group and marks the run `interrupted`; at the next start, leftover `running` rows become `interrupted` and queued runs start. The container uses tini so `SIGTERM` reaches Sift.

## Storage requirements

SQLite needs a disk with working file locks. A network file share (SMB, NFS, Azure Files, EFS) or a Mac folder shared into Docker Desktop is not one. Run one copy of Sift per data directory: the queue and the database assume a single process.
