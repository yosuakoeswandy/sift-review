import type { HealthResponse } from "@sift/api-types";
import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { MIGRATIONS_DIR } from "../paths.ts";
import * as schema from "./schema.ts";

export type Db = BetterSQLite3Database<typeof schema>;

export interface Store {
  /** Absolute path of the SQLite file. */
  file: string;
  db: Db;
  /** The underlying connection, for statements Drizzle does not cover. */
  sqlite: Database.Database;
  close(): void;
}

/** Open the SQLite file, creating it if needed, and apply any migrations it lacks. */
export function openStore(file: string): Store {
  const sqlite = new Database(file);
  try {
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("foreign_keys = ON");
    const db = drizzle(sqlite, { schema });
    migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    return { file, db, sqlite, close: () => sqlite.close() };
  } catch (error) {
    sqlite.close();
    throw error;
  }
}

/** The database part of the health report. */
export function databaseState(store: Store): HealthResponse["database"] {
  try {
    const row = store.sqlite.prepare("SELECT count(*) AS n FROM __drizzle_migrations").get() as
      { n: number } | undefined;
    return { status: "ok", path: store.file, migrations: row?.n ?? 0, error: null };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { status: "error", path: store.file, migrations: 0, error: reason };
  }
}
