# Backup, restore and update

Everything that cannot be made again lives in Sift's database: decision answers, pending comments, viewed steps, saved views, stored triages and, on a team server, sign-ins. Repository copies are fetched again by the next run, and run folders are only logs. So a backup is one file: a copy of the database.

## Back up

While Sift runs:

```
pnpm sift backup sift-backup.db
```

Add `--data-dir <folder>` if your data is not in `~/.sift`. `-` writes the backup to standard output.

On a team server in a container:

```
docker exec sift sift backup - > sift-backup.db
```

The backup is a consistent snapshot, even while people use Sift and runs are working.

## Restore

Into a data directory without a database:

```
pnpm sift restore sift-backup.db
```

To replace an existing database, add `--replace`. Sift must not be running on that data directory; restore refuses while another process has the database open. It also checks that the file is a whole Sift database before using it.

On a team server, restore into the volume while the container is stopped:

```
docker run --rm -i -v sift-data:/data sift restore - < sift-backup.db
```

Sign-ins in a backup are encrypted with the server's encryption key. Restored under a different key, people simply sign in again.

## Update

- **On your machine:** pull the new version, `pnpm install`, `pnpm build`, and start Sift. Your data stays.
- **On a team server:** build the new image and start it on the same data volume.

Sift updates its database on start. Stopping Sift stops a run in progress, which is marked interrupted; runs that were waiting start after the restart.

`docs/deploy.md` has the commands for a team server, including removing everything.
