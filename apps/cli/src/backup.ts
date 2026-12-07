// `sift backup` and `sift restore`: the data directory as one file.
//
// What cannot be made again is the database: triages and their diffs, answers,
// drafts, saved views, sessions. The clones under repos/ are fetched again by
// the next run, and the folders under runs/ are logs. So a backup is a copy of
// the database, taken with SQLite itself so that it is whole while Sift runs.

import { randomBytes } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import Database from "better-sqlite3";
import { dataPaths, resolveDataDir } from "./paths.ts";

/** Thrown with a sentence for the person at the terminal. */
export class BackupError extends Error {
  override name = "BackupError";
}

const HELP = `sift backup: copy Sift's database to one file, while Sift runs or not.
sift restore: put such a file back, into a data directory Sift is not running on.

Usage: sift backup [--data-dir <path>] <file | ->
       sift restore [--data-dir <path>] [--replace] <file | ->

"-" writes the backup to standard output, or reads it from standard input,
which is how it leaves and enters a container:

  docker exec sift sift backup - > sift-backup.db
  docker run --rm -i -v sift-data:/data sift restore - < sift-backup.db

The file holds everything Sift cannot make again: triages and their diffs,
answers, drafts, saved views and sign-ins. Clones of repositories and the logs
of runs are not in it; Sift fetches the clones again. Sign-ins are encrypted
with SIFT_ENCRYPTION_KEY: restored under another key, people sign in again.

Options:
  --data-dir <path>  The data directory. Default: $SIFT_DATA_DIR, else ~/.sift
  --replace          restore: replace a database that is already there
  -h, --help         Print this help
`;

function temporaryName(dataDir: string, what: string): string {
  return join(dataDir, `.${what}-${randomBytes(6).toString("hex")}.db`);
}

/** A sentence when `file` is not a whole database of Sift's; null when it is. */
function notADatabase(file: string): string | null {
  let db: Database.Database;
  try {
    db = new Database(file, { readonly: true, fileMustExist: true });
  } catch {
    return "it could not be opened";
  }
  try {
    const whole = db.pragma("integrity_check", { simple: true });
    if (whole !== "ok") return "SQLite says it is damaged";
    const migrations = db
      .prepare("SELECT count(*) AS n FROM sqlite_master WHERE name = '__drizzle_migrations'")
      .get() as { n: number };
    return migrations.n === 1 ? null : "it is not a database of Sift's";
  } catch {
    return "it is not a SQLite database";
  } finally {
    db.close();
  }
}

/**
 * Write a whole copy of the database of `dataDir` to `target`. Safe while
 * Sift runs: the copy is one snapshot, taken in a single read.
 * @throws BackupError
 */
export function backupDatabase(dataDir: string, target: string): void {
  const source = dataPaths(dataDir).databaseFile;
  if (!existsSync(source)) {
    throw new BackupError(`There is no database to back up at ${source}.`);
  }
  if (existsSync(target)) {
    throw new BackupError(`${target} already exists. Name a file that does not.`);
  }
  mkdirSync(dirname(target), { recursive: true });
  // It holds private repository data: readable by its owner only. SQLite
  // writes into an empty file that is already there, keeping its mode.
  writeFileSync(target, "", { flag: "wx", mode: 0o600 });
  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    db.prepare("VACUUM INTO ?").run(target);
  } catch (error) {
    rmSync(target, { force: true });
    throw new BackupError(
      `The database could not be copied: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    db.close();
  }
}

/** True when another process has the database of `file` open. */
function inUse(file: string): boolean {
  const db = new Database(file, { timeout: 0 });
  try {
    // Every open connection holds a lock on the file; taking it whole fails while one is open.
    db.pragma("locking_mode = EXCLUSIVE");
    db.exec("BEGIN EXCLUSIVE; ROLLBACK;");
    return false;
  } catch {
    return true;
  } finally {
    db.close();
  }
}

/**
 * Make `source`, a file written by `backupDatabase`, the database of
 * `dataDir`. Refuses while Sift runs on that directory, and when a database
 * is there unless `replace` is set.
 * @throws BackupError
 */
export function restoreDatabase(dataDir: string, source: string, replace = false): void {
  const target = dataPaths(dataDir).databaseFile;
  const wrong = existsSync(source) ? notADatabase(source) : "it does not exist";
  if (wrong) throw new BackupError(`${source} cannot be restored: ${wrong}.`);
  if (existsSync(target)) {
    if (!replace) {
      throw new BackupError(
        `There is already a database at ${target}. Restore into an empty data directory, or pass --replace to replace it.`,
      );
    }
    if (inUse(target)) {
      throw new BackupError(`Sift is running on ${dataDir}. Stop it, restore, and start it again.`);
    }
  }
  // The data directory holds private repository data: readable by its owner only.
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const copy = temporaryName(dataDir, "restore");
  const from = new Database(source, { readonly: true, fileMustExist: true });
  try {
    from.prepare("VACUUM INTO ?").run(copy);
  } catch (error) {
    rmSync(copy, { force: true });
    throw new BackupError(
      `The backup could not be copied into ${dataDir}: ${error instanceof Error ? error.message : String(error)}`,
    );
  } finally {
    from.close();
  }
  // What an earlier database left beside it belongs to that one.
  for (const suffix of ["-wal", "-shm"]) rmSync(target + suffix, { force: true });
  renameSync(copy, target);
}

function fail(message: string): number {
  console.error(message);
  return 1;
}

/** Run `sift backup` or `sift restore`. Returns the exit code. */
export async function backupCommand(
  command: "backup" | "restore",
  argv: string[],
): Promise<number> {
  let values, positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        "data-dir": { type: "string" },
        replace: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(`Run sift ${command} --help for the options.`);
    return 2;
  }
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  const [file, ...more] = positionals;
  if (file === undefined || more.length > 0) {
    console.error(
      `sift ${command} needs one file, or - for standard ${command === "backup" ? "output" : "input"}.`,
    );
    return 2;
  }
  const dataDir = resolveDataDir(values["data-dir"]);
  try {
    if (command === "backup") {
      if (file !== "-") {
        const target = resolve(file);
        backupDatabase(dataDir, target);
        console.error(`Backed up ${dataDir} to ${target} (${statSync(target).size} bytes).`);
        return 0;
      }
      // Through a file of the data directory: the copy must be whole before a byte leaves.
      const copy = temporaryName(dataDir, "backup");
      try {
        backupDatabase(dataDir, copy);
        await pipeline(createReadStream(copy), process.stdout, { end: false });
      } finally {
        rmSync(copy, { force: true });
      }
      return 0;
    }
    if (file !== "-") {
      restoreDatabase(dataDir, resolve(file), values.replace);
    } else {
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
      const received = temporaryName(dataDir, "received");
      try {
        await pipeline(process.stdin, createWriteStream(received, { mode: 0o600 }));
        restoreDatabase(dataDir, received, values.replace);
      } finally {
        rmSync(received, { force: true });
      }
    }
    console.error(`Restored the backup into ${dataDir}. Start Sift on it.`);
    return 0;
  } catch (error) {
    if (error instanceof BackupError) return fail(error.message);
    throw error;
  }
}
