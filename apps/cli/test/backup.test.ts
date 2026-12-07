// `sift backup` and `sift restore`: a whole copy of the database while Sift
// has it open, and putting it back into another data directory.

import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { backupDatabase, BackupError, restoreDatabase } from "../src/backup.ts";
import { openStore, type Store } from "../src/db/open.ts";
import * as schema from "../src/db/schema.ts";

const SIFT = fileURLToPath(new URL("../bin/sift.js", import.meta.url));

let dir: string;
let live: string;
let store: Store;

const view = (name: string) => ({ userLogin: "ann", name, filters: {} });
const views = (from: Store) =>
  from.db
    .select({ name: schema.savedViews.name })
    .from(schema.savedViews)
    .all()
    .map((row) => row.name)
    .sort((a, b) => b.localeCompare(a));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sift-backup-"));
  live = join(dir, "live");
  mkdirSync(live);
  store = openStore(join(live, "sift.db"));
  store.db.insert(schema.savedViews).values(view("before")).run();
});

afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a backup", () => {
  it("is a whole copy taken while Sift has the database open, without what came after it", () => {
    const file = join(dir, "backups", "sift-backup.db");
    backupDatabase(live, file);
    store.db.insert(schema.savedViews).values(view("after")).run();

    const fresh = join(dir, "fresh");
    restoreDatabase(fresh, file);
    expect(readdirSync(fresh)).toEqual(["sift.db"]);
    const restored = openStore(join(fresh, "sift.db"));
    try {
      expect(views(restored)).toEqual(["before"]);
      expect(restored.sqlite.pragma("journal_mode", { simple: true })).toBe("wal");
    } finally {
      restored.close();
    }
    // The running Sift was not disturbed.
    expect(views(store)).toEqual(["before", "after"]);
  });

  it("is readable by its owner only", () => {
    const file = join(dir, "sift-backup.db");
    backupDatabase(live, file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("does not replace a file, and says when there is nothing to copy", () => {
    const file = join(dir, "sift-backup.db");
    backupDatabase(live, file);
    expect(() => backupDatabase(live, file)).toThrow(/already exists/);
    expect(() => backupDatabase(join(dir, "nowhere"), join(dir, "x.db"))).toThrow(
      /There is no database to back up/,
    );
  });
});

describe("a restore", () => {
  it("refuses a data directory that has a database, and one Sift is running on", () => {
    const file = join(dir, "sift-backup.db");
    backupDatabase(live, file);
    expect(() => restoreDatabase(live, file)).toThrow(/There is already a database/);
    expect(() => restoreDatabase(live, file, true)).toThrow(/Sift is running on/);
    // Another process, as `sift restore` is beside a running Sift.
    const other = spawnSync(
      process.execPath,
      [SIFT, "restore", "--data-dir", live, "--replace", file],
      {
        encoding: "utf8",
      },
    );
    expect(other.status).toBe(1);
    expect(other.stderr).toMatch(/Sift is running on/);
    expect(views(store)).toEqual(["before"]);

    store.db.insert(schema.savedViews).values(view("after")).run();
    store.close();
    restoreDatabase(live, file, true);
    store = openStore(join(live, "sift.db"));
    expect(views(store)).toEqual(["before"]);
    expect(readdirSync(live)).toEqual(expect.arrayContaining(["sift.db"]));
  });

  it("refuses a file that is not a database of Sift's", () => {
    const junk = join(dir, "junk.db");
    writeFileSync(junk, "not a database");
    expect(() => restoreDatabase(join(dir, "fresh"), junk)).toThrow(BackupError);
    expect(() => restoreDatabase(join(dir, "fresh"), join(dir, "missing.db"))).toThrow(
      /it does not exist/,
    );
    expect(existsSync(join(dir, "fresh", "sift.db"))).toBe(false);
  });
});

describe("the commands", () => {
  it("send a backup through standard output and take one from standard input", () => {
    const backup = execFileSync(process.execPath, [SIFT, "backup", "--data-dir", live, "-"], {
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(backup.subarray(0, 15).toString()).toBe("SQLite format 3");
    // Nothing is left behind in the data directory.
    expect(readdirSync(live).filter((name) => name.startsWith("."))).toEqual([]);

    const fresh = join(dir, "fresh");
    const restore = spawnSync(process.execPath, [SIFT, "restore", "--data-dir", fresh, "-"], {
      input: backup,
      encoding: "utf8",
    });
    expect(restore.stderr).toMatch(/^Restored the backup into /);
    expect(restore.status).toBe(0);
    expect(readdirSync(fresh)).toEqual(["sift.db"]);
    const restored = openStore(join(fresh, "sift.db"));
    try {
      expect(views(restored)).toEqual(["before"]);
    } finally {
      restored.close();
    }
  });
});
