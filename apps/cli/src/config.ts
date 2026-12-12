// Sift's settings, from one of two sources. `sift` reads <data dir>/config.json,
// written with defaults on first run and never rewritten by Sift after that,
// so a person's edits are safe. `sift serve` reads its environment and writes
// nothing. Both give the same Config to the rest of the code.

import { createPrivateKey } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { resolve } from "node:path";
import {
  CLAUDE_API_DEFAULT_MODEL,
  COPILOT_SDK_DEFAULT_MODEL,
  DEFAULT_EFFORT,
  EFFORT_LEVELS,
  PROVIDER_NAMES,
  type ProviderName,
} from "@sift/agent";
import { z } from "zod";
import type { AppSettings } from "./auth/github-app.ts";
import { parseEncryptionKey } from "./auth/secrets.ts";
import type { DataPaths } from "./paths.ts";
import { LIMIT_NAMES, type RunLimits } from "./triage/limits.ts";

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
      /**
       * What runs triage: a coding-agent command-line tool (`claude`, `copilot`),
       * or the Anthropic API called by Sift itself (`claude-api`).
       */
      provider: z.enum(PROVIDER_NAMES).default("claude"),
      /** Model name passed to the tool; null uses the provider's default model. */
      model: z.string().min(1).nullable().default(null),
      /** How hard the model thinks: low, medium or high. */
      effort: z
        .enum(EFFORT_LEVELS, { error: `must be ${EFFORT_LEVELS.join(", ")}` })
        .default(DEFAULT_EFFORT),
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
  effort: string;
  autoTriage: string;
  timeoutMinutes: string;
}

/** The keys of config.json. */
export const FILE_SETTING_KEYS: SettingNames = {
  provider: "agent.provider",
  model: "agent.model",
  effort: "agent.effort",
  autoTriage: "triage.auto",
  timeoutMinutes: "triage.timeoutMinutes",
};

export const FILE_SETTING_NAMES = Object.fromEntries(
  Object.entries(FILE_SETTING_KEYS).map(([name, key]) => [name, `${key} in config.json`]),
) as unknown as SettingNames;

export const ENV_SETTING_NAMES: SettingNames = {
  provider: "SIFT_AGENT_PROVIDER",
  model: "SIFT_AGENT_MODEL",
  effort: "SIFT_AGENT_EFFORT",
  autoTriage: "SIFT_TRIAGE_AUTO",
  timeoutMinutes: "SIFT_TRIAGE_TIMEOUT_MINUTES",
};

export function settingNames(origin: SettingsOrigin): SettingNames {
  return origin.source === "file" ? FILE_SETTING_NAMES : ENV_SETTING_NAMES;
}

/** How people sign in to a shared Sift, and who may. */
export interface SignInSettings {
  app: AppSettings;
  /** Encrypts the tokens Sift stores. 32 bytes. */
  encryptionKey: Buffer;
  /** GitHub logins that may sign in, lower case. */
  allowedUsers: string[];
  /** Organizations whose people may sign in, lower case. */
  allowedOrgs: string[];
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
  signIn: SignInSettings | null;
  /** The Anthropic API key; null in sample mode and with `copilot-sdk`. */
  apiKey: string | null;
  /** Variables of an earlier Sift that are set and no longer read, for one line in the log. */
  ignored: string[];
  /** How many runs, and how much money, a day allows. */
  limits: RunLimits;
}

/** The limits of a deployment that sets none. */
export const DEFAULT_LIMITS = {
  runsPerDay: 200,
  runsPerPersonPerDay: 50,
  usdPerDay: 20,
} satisfies RunLimits;

/** The providers `sift serve` offers, its default first. */
export const SERVER_PROVIDERS = [
  "claude-api",
  "copilot-sdk",
] as const satisfies readonly ProviderName[];

/** Providers that start an agent tool on a person's own login: only for the local `sift`. */
const LOCAL_ONLY_PROVIDERS = {
  claude:
    "SIFT_AGENT_PROVIDER=claude is not offered by sift serve: Claude Code runs only in the local sift, on a person's own login. Leave SIFT_AGENT_PROVIDER unset, or set it to claude-api, which uses ANTHROPIC_API_KEY.",
  copilot:
    "SIFT_AGENT_PROVIDER=copilot is not offered by sift serve: the Copilot CLI runs only in the local sift, on a person's own login. For Copilot billed to each repository's organization, set SIFT_AGENT_PROVIDER=copilot-sdk.",
} as const;

/** Every variable `sift serve` reads, for its help. */
export const SERVER_VARIABLES: { name: string; value: string; about: string }[] = [
  { name: "SIFT_DATA_DIR", value: "required", about: "Folder for the database, clones and runs" },
  { name: "SIFT_PORT", value: String(DEFAULT_PORT), about: "Port to listen on" },
  {
    name: "SIFT_LISTEN_ADDRESS",
    value: "127.0.0.1",
    about: "Address to listen on, such as 0.0.0.0 for every address",
  },
  {
    name: "SIFT_CONTAINER",
    value: "unset; 1 in the image",
    about: "Says Sift runs in its container image, which allows --sample on 0.0.0.0",
  },
  {
    name: "SIFT_PUBLIC_URL",
    value: "http://localhost:<port>",
    about: "The address people open: https://, or http:// on a loopback address",
  },
  { name: "SIFT_GITHUB_APP_ID", value: "required", about: "The id of Sift's GitHub App" },
  { name: "SIFT_GITHUB_APP_CLIENT_ID", value: "required", about: "The App's client id" },
  { name: "SIFT_GITHUB_APP_CLIENT_SECRET", value: "required", about: "The App's client secret" },
  {
    name: "SIFT_GITHUB_APP_PRIVATE_KEY",
    value: "required, or the _FILE variable",
    about: "The App's private key (PEM)",
  },
  {
    name: "SIFT_GITHUB_APP_PRIVATE_KEY_FILE",
    value: "unset",
    about: "A file holding the App's private key, in place of the variable",
  },
  {
    name: "SIFT_ENCRYPTION_KEY",
    value: "required",
    about: "32 random bytes, base64 (openssl rand -base64 32), that encrypt stored tokens",
  },
  {
    name: "SIFT_ALLOWED_USERS",
    value: "unset",
    about: "GitHub logins that may sign in, separated by commas",
  },
  {
    name: "SIFT_ALLOWED_ORGS",
    value: "unset",
    about:
      "Organizations whose people may sign in, separated by commas. One of the two lists is required",
  },
  {
    name: "SIFT_AGENT_PROVIDER",
    value: SERVER_PROVIDERS[0],
    about:
      "What runs triage: claude-api, the Anthropic API called by Sift itself; or copilot-sdk, Copilot through its SDK billed to each repository's organization (untested). Neither gives the model any tool but Sift's functions",
  },
  {
    name: "SIFT_AGENT_MODEL",
    value: `${CLAUDE_API_DEFAULT_MODEL}; ${COPILOT_SDK_DEFAULT_MODEL} with copilot-sdk`,
    about: "The model each run uses",
  },
  {
    name: "SIFT_AGENT_EFFORT",
    value: DEFAULT_EFFORT,
    about: `How hard the model thinks: ${EFFORT_LEVELS.join(", ")}. Left unset for a model that takes none`,
  },
  { name: "SIFT_TRIAGE_AUTO", value: "false", about: "Triage pull requests that request review" },
  { name: "SIFT_TRIAGE_TIMEOUT_MINUTES", value: "20", about: "Time limit of one run" },
  {
    name: "SIFT_SYNC_INTERVAL_MINUTES",
    value: "3",
    about: "Minutes between inbox refreshes; 0 for none",
  },
  {
    name: LIMIT_NAMES.runsPerDay,
    value: String(DEFAULT_LIMITS.runsPerDay),
    about: "Runs a day for everybody together; 0 for no limit",
  },
  {
    name: LIMIT_NAMES.runsPerPersonPerDay,
    value: String(DEFAULT_LIMITS.runsPerPersonPerDay),
    about: "Runs a day that one person may cause; 0 for no limit",
  },
  {
    name: LIMIT_NAMES.usdPerDay,
    value: String(DEFAULT_LIMITS.usdPerDay),
    about: "Dollars a day for runs, by the costs the agent tool reports; 0 for no limit",
  },
  {
    name: "ANTHROPIC_API_KEY",
    value: "required with claude-api",
    about: "The API key that pays for runs",
  },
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

  const sample = options.sample === true;
  // The sample has no sign-in and nothing private. A loopback address, or
  // every address inside the container image, whose port is published on the
  // host's loopback address. With sign-in, any address.
  const listenAddress = read("SIFT_LISTEN_ADDRESS") ?? "127.0.0.1";
  const inContainer = read("SIFT_CONTAINER") === "1";
  if (isIP(listenAddress) === 0) {
    problems.push(
      `SIFT_LISTEN_ADDRESS must be an IP address, such as 127.0.0.1 (got "${listenAddress}").`,
    );
  } else if (sample && isWildcardAddress(listenAddress)) {
    if (!inContainer) {
      problems.push(
        `SIFT_LISTEN_ADDRESS can be ${listenAddress} with --sample only inside Sift's container image. Use 127.0.0.1.`,
      );
    }
  } else if (sample && !isLoopbackAddress(listenAddress)) {
    problems.push(
      `SIFT_LISTEN_ADDRESS must be a loopback address such as 127.0.0.1 with --sample (got "${listenAddress}").`,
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
    } else if (sample && !isLoopbackHost(parsed.hostname)) {
      problems.push(
        `SIFT_PUBLIC_URL must be a loopback address, such as http://localhost:${port}, with --sample (got "${publicRaw}").`,
      );
    } else if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
      problems.push(
        `SIFT_PUBLIC_URL must start with https:// unless it is a loopback address: the sign-in cookie is only sent over HTTPS (got "${publicRaw}").`,
      );
    } else {
      publicUrl = parsed;
    }
  } catch {
    problems.push(`SIFT_PUBLIC_URL is not an address (got "${publicRaw}").`);
  }

  const signIn = sample ? null : signInFromEnv(read, problems);

  const providerRaw = read("SIFT_AGENT_PROVIDER") ?? SERVER_PROVIDERS[0];
  let provider: ProviderName = SERVER_PROVIDERS[0];
  if ((SERVER_PROVIDERS as readonly string[]).includes(providerRaw)) {
    provider = providerRaw as ProviderName;
  } else if (Object.hasOwn(LOCAL_ONLY_PROVIDERS, providerRaw)) {
    problems.push(LOCAL_ONLY_PROVIDERS[providerRaw as keyof typeof LOCAL_ONLY_PROVIDERS]);
  } else {
    problems.push(
      `SIFT_AGENT_PROVIDER must be ${SERVER_PROVIDERS.join(" or ")} (got "${providerRaw}").`,
    );
  }

  const model = read("SIFT_AGENT_MODEL") ?? null;
  if (model !== null && !/^[\w.:@/-]+$/.test(model)) {
    problems.push(
      `SIFT_AGENT_MODEL must be a model name, such as claude-haiku-5-5 (got "${model}").`,
    );
  }

  const effortRaw = read("SIFT_AGENT_EFFORT") ?? DEFAULT_EFFORT;
  if (!(EFFORT_LEVELS as readonly string[]).includes(effortRaw)) {
    problems.push(`SIFT_AGENT_EFFORT must be ${EFFORT_LEVELS.join(", ")} (got "${effortRaw}").`);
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
  // copilot-sdk gives a run one installation token, made after the run
  // starts, which lasts an hour: a run within the hour never outlives it.
  if (provider === "copilot-sdk" && timeoutMinutes > 60) {
    problems.push(
      `SIFT_TRIAGE_TIMEOUT_MINUTES must be at most 60 with copilot-sdk, the hour a run's installation token lasts (got "${read("SIFT_TRIAGE_TIMEOUT_MINUTES")}").`,
    );
  }
  const interval = number("SIFT_SYNC_INTERVAL_MINUTES", 3, 0, 1440, false);
  if (interval > 0 && interval < 1) {
    problems.push(
      `SIFT_SYNC_INTERVAL_MINUTES must be 0, for no background refresh, or at least 1 (got "${read("SIFT_SYNC_INTERVAL_MINUTES")}").`,
    );
  }

  // 0 turns a limit off. Days are those of UTC.
  const limit = (name: string, fallback: number, whole: boolean): number | null => {
    const value = number(name, fallback, 0, 1_000_000, whole);
    return value === 0 ? null : value;
  };
  const limits: RunLimits = {
    runsPerDay: limit(LIMIT_NAMES.runsPerDay, DEFAULT_LIMITS.runsPerDay, true),
    runsPerPersonPerDay: limit(
      LIMIT_NAMES.runsPerPersonPerDay,
      DEFAULT_LIMITS.runsPerPersonPerDay,
      true,
    ),
    usdPerDay: limit(LIMIT_NAMES.usdPerDay, DEFAULT_LIMITS.usdPerDay, false),
  };

  // Runs of an earlier Sift started an agent tool inside a boundary of the
  // kernel. No provider of `sift serve` starts one now.
  const ignored = ["SIFT_RUN_BOUNDARY"].filter((name) => read(name) !== undefined);

  const apiKey = provider === "claude-api" ? (read("ANTHROPIC_API_KEY") ?? null) : null;
  if (!sample && provider === "claude-api" && apiKey === null) {
    problems.push("ANTHROPIC_API_KEY is not set: triage runs are paid for with this key.");
  }

  if (problems.length > 0) throw new ConfigError(problems.join("\n"));

  const config = configSchema.parse({
    port,
    openBrowser: false,
    sync: { intervalMinutes: Math.max(interval, 1) },
    agent: { provider, model, effort: effortRaw },
    triage: { auto, timeoutMinutes },
  });
  return {
    config,
    dataDir: dataDirRaw ? resolve(dataDirRaw) : "",
    listenAddress,
    publicUrl,
    poll: interval > 0,
    signIn,
    apiKey,
    ignored,
    limits,
  };
}

/** A comma-separated list of GitHub names, lower case. */
function names(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((one) => one.trim().toLowerCase())
    .filter((one) => one.length > 0);
}

const GITHUB_NAME = /^[a-z0-9](?:[a-z0-9-]{0,38})$/;

/** The GitHub App and who may sign in, adding a sentence to `problems` for each one wrong. */
function signInFromEnv(
  read: (name: string) => string | undefined,
  problems: string[],
): SignInSettings | null {
  const before = problems.length;
  const required = (name: string, what: string): string => {
    const value = read(name);
    if (value === undefined) problems.push(`${name} is not set: ${what}.`);
    return value ?? "";
  };
  const appId = required("SIFT_GITHUB_APP_ID", "the id of Sift's GitHub App, on its settings page");
  if (appId && !/^\d+$/.test(appId)) {
    problems.push(`SIFT_GITHUB_APP_ID must be the App's number (got "${appId}").`);
  }
  const clientId = required("SIFT_GITHUB_APP_CLIENT_ID", "the App's client id, for signing in");
  const clientSecret = required(
    "SIFT_GITHUB_APP_CLIENT_SECRET",
    "a client secret of the App, for signing in",
  );

  let privateKey = read("SIFT_GITHUB_APP_PRIVATE_KEY")?.replace(/\\n/g, "\n");
  const keyFile = read("SIFT_GITHUB_APP_PRIVATE_KEY_FILE");
  if (privateKey === undefined && keyFile !== undefined) {
    try {
      privateKey = readFileSync(keyFile, "utf8");
    } catch {
      problems.push(
        `SIFT_GITHUB_APP_PRIVATE_KEY_FILE names a file Sift cannot read ("${keyFile}").`,
      );
    }
  } else if (privateKey === undefined) {
    problems.push(
      "SIFT_GITHUB_APP_PRIVATE_KEY is not set: the App's private key (PEM), or name its file in SIFT_GITHUB_APP_PRIVATE_KEY_FILE.",
    );
  }
  if (privateKey !== undefined) {
    try {
      createPrivateKey(privateKey);
    } catch {
      problems.push(
        `${read("SIFT_GITHUB_APP_PRIVATE_KEY") !== undefined ? "SIFT_GITHUB_APP_PRIVATE_KEY" : "SIFT_GITHUB_APP_PRIVATE_KEY_FILE"} is not a private key in PEM, as GitHub gives it.`,
      );
    }
  }

  const keyText = required(
    "SIFT_ENCRYPTION_KEY",
    "32 random bytes that encrypt the tokens Sift stores; make one with `openssl rand -base64 32`",
  );
  const encryptionKey = keyText ? parseEncryptionKey(keyText) : null;
  if (keyText && !encryptionKey) {
    problems.push(
      "SIFT_ENCRYPTION_KEY must be 32 bytes as base64 or as 64 hexadecimal digits; make one with `openssl rand -base64 32`.",
    );
  }

  const allowedUsers = names(read("SIFT_ALLOWED_USERS"));
  const allowedOrgs = names(read("SIFT_ALLOWED_ORGS"));
  if (allowedUsers.length === 0 && allowedOrgs.length === 0) {
    problems.push(
      "SIFT_ALLOWED_USERS and SIFT_ALLOWED_ORGS are both empty: name the GitHub logins, or the organizations, whose people may sign in.",
    );
  }
  for (const [variable, list] of [
    ["SIFT_ALLOWED_USERS", allowedUsers],
    ["SIFT_ALLOWED_ORGS", allowedOrgs],
  ] as const) {
    const wrong = list.filter((one) => !GITHUB_NAME.test(one));
    if (wrong.length > 0) {
      problems.push(`${variable} must hold GitHub names separated by commas (got "${wrong[0]}").`);
    }
  }

  if (problems.length > before || !privateKey || !encryptionKey) return null;
  return {
    app: { appId, clientId, clientSecret, privateKey },
    encryptionKey,
    allowedUsers,
    allowedOrgs,
  };
}
