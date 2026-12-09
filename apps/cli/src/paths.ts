import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Where Sift keeps one person's settings and data. */
export interface DataPaths {
  dataDir: string;
  /** Settings. */
  configFile: string;
  /** The SQLite file. */
  databaseFile: string;
  /** Sift's own clones of repositories, created when the first triage runs. */
  reposDir: string;
}

/**
 * The data directory: the --data-dir flag, else the SIFT_DATA_DIR environment
 * variable, else ~/.sift. Tests and development point it somewhere else so
 * they never touch real data.
 */
export function resolveDataDir(
  flag: string | undefined,
  env: Record<string, string | undefined> = process.env,
): string {
  const chosen = flag || env.SIFT_DATA_DIR;
  return chosen ? resolve(chosen) : join(homedir(), ".sift");
}

export function dataPaths(dataDir: string): DataPaths {
  return {
    dataDir,
    configFile: join(dataDir, "config.json"),
    databaseFile: join(dataDir, "sift.db"),
    reposDir: join(dataDir, "repos"),
  };
}

/** The folder that holds Sift's own code: the repository, or /app in the container image. */
export const APP_DIR = fileURLToPath(new URL("../../..", import.meta.url));

/** The SQL migrations shipped with the command. */
export const MIGRATIONS_DIR = fileURLToPath(new URL("../drizzle", import.meta.url));

/** The sample pull request that `sift --sample` serves. */
export const SAMPLE_DIR = fileURLToPath(new URL("../../../fixtures/acme-shop-88", import.meta.url));

/** The triage skill, copied into each run's folder. */
export const SKILL_DIR = fileURLToPath(new URL("../../../skills/sift-pr-triage", import.meta.url));

/** The built web app (`pnpm build` writes it). */
export const WEB_DIST_DIR = fileURLToPath(new URL("../../web/dist", import.meta.url));
