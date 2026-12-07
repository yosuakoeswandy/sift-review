// Sift's settings, from one of two sources. `sift` reads <data dir>/config.json,
// written with defaults on first run and never rewritten by Sift after that,
// so a person's edits are safe. `sift serve` reads its environment and writes
// nothing. Both give the same Config to the rest of the code.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { resolve } from "node:path";
import { CLAUDE_DEFAULT_MODEL } from "@sift/agent";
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

// ---------------------------------------------------------------------------
// Settings from the environment, for `sift serve`. The same Config as the
// file gives, plus what only a server has.

/** Where the settings were read, and the name of each where it is changed. */
export type SettingsOrigin = { source: "file"; configFile: string } | { source: "environment" };

/** The name a person changes a setting by, for messages and the settings page. */
export interface SettingNames {
  provider: string;
  model: string;
  autoTriage: string;
  timeoutMinutes: string;
}

/** The keys of config.json. */
export const FILE_SETTING_KEYS: SettingNames = {
  provider: "agent.provider",
  model: "agent.model",
  autoTriage: "triage.auto",
  timeoutMinutes: "triage.timeoutMinutes",
};

export const FILE_SETTING_NAMES = Object.fromEntries(
  Object.entries(FILE_SETTING_KEYS).map(([name, key]) => [name, `${key} in config.json`]),
) as unknown as SettingNames;

export const ENV_SETTING_NAMES: SettingNames = {
  provider: "SIFT_AGENT_PROVIDER",
  model: "SIFT_AGENT_MODEL",
  autoTriage: "SIFT_TRIAGE_AUTO",
  timeoutMinutes: "SIFT_TRIAGE_TIMEOUT_MINUTES",
};

export function settingNames(origin: SettingsOrigin): SettingNames {
  return origin.source === "file" ? FILE_SETTING_NAMES : ENV_SETTING_NAMES;
}

export interface ServerSettings {
  config: Config;
  dataDir: string;
  /** The address the server listens on. */
  listenAddress: string;
  /** The address people open. Its host is the one Sift answers to. */
  publicUrl: URL;
  /** Refresh the inbox in the background. */
  poll: boolean;
  /** Null only in sample mode. */
  githubToken: string | null;
  /** Null only in sample mode. */
  apiKey: string | null;
}

/** Every variable `sift serve` reads, for its help. */
export const SERVER_VARIABLES: { name: string; value: string; about: string }[] = [
  { name: "SIFT_DATA_DIR", value: "required", about: "Folder for the database, clones and runs" },
  { name: "SIFT_PORT", value: String(DEFAULT_PORT), about: "Port to listen on" },
  {
    name: "SIFT_LISTEN_ADDRESS",
    value: "127.0.0.1",
    about: "Address to listen on: a loopback address, or 0.0.0.0 inside the container image",
  },
  {
    name: "SIFT_CONTAINER",
    value: "unset; 1 in the image",
    about: "Says Sift runs in its container image, which allows SIFT_LISTEN_ADDRESS=0.0.0.0",
  },
  {
    name: "SIFT_PUBLIC_URL",
    value: "http://localhost:<port>",
    about: "The address people open. Must be a loopback address",
  },
  { name: "SIFT_AGENT_PROVIDER", value: "claude", about: "The agent tool. Only claude" },
  { name: "SIFT_AGENT_MODEL", value: CLAUDE_DEFAULT_MODEL, about: "The model each run uses" },
  { name: "SIFT_TRIAGE_AUTO", value: "false", about: "Triage pull requests that request review" },
  { name: "SIFT_TRIAGE_TIMEOUT_MINUTES", value: "20", about: "Time limit of one run" },
  {
    name: "SIFT_SYNC_INTERVAL_MINUTES",
    value: "3",
    about: "Minutes between inbox refreshes; 0 for none",
  },
  { name: "GITHUB_TOKEN", value: "required", about: "The GitHub token Sift acts with" },
  { name: "ANTHROPIC_API_KEY", value: "required", about: "The API key that pays for runs" },
];

const LOOPBACK_V4 = /^127(?:\.\d{1,3}){3}$/;

/** True for an IP address that every network interface answers on. */
export function isWildcardAddress(address: string): boolean {
  return address === "0.0.0.0" || /^[0:]+$/.test(address);
}

/** True for an IP address that only this machine can reach. */
export function isLoopbackAddress(address: string): boolean {
  return LOOPBACK_V4.test(address) || /^(0{0,4}:){2,7}0{0,3}1$/.test(address) || address === "::1";
}

/** True for a host name that only reaches this machine. */
export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "[::1]" || LOOPBACK_V4.test(host);
}

/**
 * Read the settings of `sift serve` from the environment.
 * @throws ConfigError naming each variable that is missing or wrong, one sentence each
 */
export function serverSettingsFromEnv(
  env: Record<string, string | undefined>,
  options: { sample?: boolean } = {},
): ServerSettings {
  const problems: string[] = [];
  const read = (name: string): string | undefined => {
    const value = env[name]?.trim();
    return value === "" ? undefined : value;
  };
  const number = (
    name: string,
    fallback: number,
    min: number,
    max: number,
    whole: boolean,
  ): number => {
    const raw = read(name);
    if (raw === undefined) return fallback;
    const value = Number(raw);
    if (
      !Number.isFinite(value) ||
      value < min ||
      value > max ||
      (whole && !Number.isInteger(value))
    ) {
      problems.push(
        `${name} must be ${whole ? "a whole number" : "a number"} from ${min} to ${max} (got "${raw}").`,
      );
      return fallback;
    }
    return value;
  };

  const dataDirRaw = read("SIFT_DATA_DIR");
  if (dataDirRaw === undefined && !options.sample) {
    problems.push("SIFT_DATA_DIR is not set: name the folder for Sift's data, such as /data.");
  }

  const port = number("SIFT_PORT", DEFAULT_PORT, 0, 65535, true);

  // Server mode has no sign-in: whoever reaches the port acts with GITHUB_TOKEN.
  // Only a loopback address, or every address inside the container image,
  // whose port is published on the host's loopback address.
  const listenAddress = read("SIFT_LISTEN_ADDRESS") ?? "127.0.0.1";
  const inContainer = read("SIFT_CONTAINER") === "1";
  if (isIP(listenAddress) === 0) {
    problems.push(
      `SIFT_LISTEN_ADDRESS must be an IP address, such as 127.0.0.1 (got "${listenAddress}").`,
    );
  } else if (isWildcardAddress(listenAddress)) {
    if (!inContainer) {
      problems.push(
        `SIFT_LISTEN_ADDRESS can be ${listenAddress} only inside Sift's container image: anywhere else it lets every machine on the network act with GITHUB_TOKEN, because server mode has no sign-in. Use 127.0.0.1.`,
      );
    }
  } else if (!isLoopbackAddress(listenAddress)) {
    problems.push(
      `SIFT_LISTEN_ADDRESS must be a loopback address such as 127.0.0.1, because server mode has no sign-in (got "${listenAddress}").`,
    );
  }

  const publicRaw = read("SIFT_PUBLIC_URL") ?? `http://localhost:${port}`;
  let publicUrl = new URL(`http://localhost:${port}`);
  try {
    const parsed = new URL(publicRaw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      problems.push(`SIFT_PUBLIC_URL must start with http:// or https:// (got "${publicRaw}").`);
    } else if (parsed.pathname !== "/" || parsed.search || parsed.hash || parsed.username) {
      problems.push(
        `SIFT_PUBLIC_URL must be an address without a path, such as http://localhost:${port} (got "${publicRaw}").`,
      );
    } else if (!isLoopbackHost(parsed.hostname)) {
      problems.push(
        `SIFT_PUBLIC_URL must be a loopback address, such as http://localhost:${port}: server mode has no sign-in, so it must not be reachable from other machines (got "${publicRaw}").`,
      );
    } else {
      publicUrl = parsed;
    }
  } catch {
    problems.push(`SIFT_PUBLIC_URL is not an address (got "${publicRaw}").`);
  }

  const provider = read("SIFT_AGENT_PROVIDER") ?? "claude";
  if (provider === "copilot") {
    problems.push(
      "SIFT_AGENT_PROVIDER cannot be copilot in server mode: the Copilot CLI would run on one person's own login. Use claude.",
    );
  } else if (provider !== "claude") {
    problems.push(`SIFT_AGENT_PROVIDER must be claude (got "${provider}").`);
  }

  const model = read("SIFT_AGENT_MODEL") ?? null;
  if (model !== null && !/^[\w.:@/-]+$/.test(model)) {
    problems.push(
      `SIFT_AGENT_MODEL must be a model name, such as claude-haiku-5-5 (got "${model}").`,
    );
  }

  let auto = false;
  const autoRaw = read("SIFT_TRIAGE_AUTO");
  if (autoRaw !== undefined) {
    if (/^(true|1)$/i.test(autoRaw)) auto = true;
    else if (!/^(false|0)$/i.test(autoRaw)) {
      problems.push(`SIFT_TRIAGE_AUTO must be true or false (got "${autoRaw}").`);
    }
  }

  const timeoutMinutes = number("SIFT_TRIAGE_TIMEOUT_MINUTES", 20, 1, 1440, false);
  const interval = number("SIFT_SYNC_INTERVAL_MINUTES", 3, 0, 1440, false);
  if (interval > 0 && interval < 1) {
    problems.push(
      `SIFT_SYNC_INTERVAL_MINUTES must be 0, for no background refresh, or at least 1 (got "${read("SIFT_SYNC_INTERVAL_MINUTES")}").`,
    );
  }

  const githubToken = read("GITHUB_TOKEN") ?? null;
  const apiKey = read("ANTHROPIC_API_KEY") ?? null;
  if (!options.sample) {
    if (githubToken === null) {
      problems.push("GITHUB_TOKEN is not set: Sift reads and writes GitHub with this token.");
    }
    if (apiKey === null) {
      problems.push("ANTHROPIC_API_KEY is not set: triage runs are paid for with this key.");
    }
  }

  if (problems.length > 0) throw new ConfigError(problems.join("\n"));

  const config = configSchema.parse({
    port,
    openBrowser: false,
    sync: { intervalMinutes: Math.max(interval, 1) },
    agent: { provider: "claude", model },
    triage: { auto, timeoutMinutes },
  });
  return {
    config,
    dataDir: dataDirRaw ? resolve(dataDirRaw) : "",
    listenAddress,
    publicUrl,
    poll: interval > 0,
    githubToken,
    apiKey,
  };
}
