// Migrations of an existing database: what each one carries over.

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openStore } from "../src/db/open.ts";
import * as schema from "../src/db/schema.ts";
import { MIGRATIONS_DIR } from "../src/paths.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sift-migrations-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A database as the first migration left it. */
function atFirstMigration(file: string): Database.Database {
  const only = join(dir, "first");
  cpSync(MIGRATIONS_DIR, only, { recursive: true });
  const journalFile = join(only, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(journalFile, "utf8")) as { entries: unknown[] };
  journal.entries = journal.entries.slice(0, 1);
  writeFileSync(journalFile, JSON.stringify(journal));
  const sqlite = new Database(file);
  migrate(drizzle(sqlite), { migrationsFolder: only });
  return sqlite;
}

describe("0001: sessions and repositories added per person", () => {
  it("keeps each added repository for every login that used Sift", () => {
    const file = join(dir, "sift.db");
    const old = atFirstMigration(file);
    const now = Date.now();
    old
      .prepare(
        "INSERT INTO repos (owner, name, tracked, created_at, updated_at) VALUES ('acme', 'shop', 1, ?, ?), ('acme', 'docs', 0, ?, ?)",
      )
      .run(now, now, now, now);
    old
      .prepare(
        "INSERT INTO prefs (user_login, key, value, updated_at) VALUES ('dnovak', 'inbox-synced-at', '\"x\"', ?)",
      )
      .run(now);
    old.close();

    const store = openStore(file);
    try {
      const rows = store.sqlite
        .prepare(
          "SELECT t.user_login AS login, r.name AS repo FROM tracked_repos t JOIN repos r ON r.id = t.repo_id",
        )
        .all();
      expect(rows).toEqual([{ login: "dnovak", repo: "shop" }]);
      expect(store.db.select().from(schema.sessions).all()).toEqual([]);
    } finally {
      store.close();
    }
  });
});
