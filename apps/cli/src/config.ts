// Settings in <data dir>/config.json. Written with defaults on first run and
// never rewritten by Sift after that, so a person's edits are safe.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { z } from "zod";
import type { DataPaths } from "./paths.ts";

/** 7438 spells SIFT on a phone keypad. */
export const DEFAULT_PORT = 7438;

// Unknown keys are kept, so a config written by a newer Sift still loads.
const configSchema = z.looseObject({
  /** Port of the local server. */
  port: z.int().min(0).max(65535).default(DEFAULT_PORT),
  /** Open the app in the browser when sift starts. */
  openBrowser: z.boolean().default(true),
  sync: z
    .looseObject({
      /** Minutes between refreshes of the inbox from GitHub. */
      intervalMinutes: z.number().min(1).max(1440).default(3),
    })
    .prefault({}),
  agent: z
    .looseObject({
      /** Which coding-agent command-line tool runs triage. */
      provider: z.enum(["claude", "copilot"]).default("claude"),
      /** Model name passed to the tool; null uses the provider's default model. */
      model: z.string().min(1).nullable().default(null),
    })
    .prefault({}),
  triage: z
    .looseObject({
      /** Triage every pull request that requests the person's review. Off: runs spend their subscription. */
      auto: z.boolean().default(false),
      /** A run is stopped and marked failed after this many minutes. */
      timeoutMinutes: z.number().positive().default(20),
    })
    .prefault({}),
});

export type Config = z.infer<typeof configSchema>;

export class ConfigError extends Error {
  override name = "ConfigError";
}

export function defaultConfig(): Config {
  return configSchema.parse({});
}

/**
 * Read the settings, creating the data directory and a config file with
 * defaults on first run.
 * @throws ConfigError when the file exists but cannot be used
 */
export function loadConfig(paths: DataPaths): { config: Config; created: boolean } {
  if (!existsSync(paths.configFile)) {
    // The data directory holds private repository data: readable by its owner only.
    mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });
    const config = defaultConfig();
    writeFileSync(paths.configFile, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
    return { config, created: true };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(paths.configFile, "utf8"));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`${paths.configFile} is not valid JSON: ${reason}`);
  }
  const parsed = configSchema.safeParse(raw);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `  ${issue.path.join(".") || "(file)"}: ${issue.message}`)
      .join("\n");
    throw new ConfigError(`${paths.configFile} has settings Sift cannot use:\n${problems}`);
  }
  return { config: parsed.data, created: false };
}
