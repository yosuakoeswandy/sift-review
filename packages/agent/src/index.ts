export {
  CLAUDE_DEFAULT_MODEL,
  CLAUDE_MIN_VERSION,
  claudeArgs,
  claudeProvider,
  localTime,
  readClaudeEvents,
  type ClaudeOptions,
} from "./claude.ts";
export {
  COPILOT_DEFAULT_MODEL,
  copilotArgs,
  copilotProvider,
  type CopilotOptions,
} from "./copilot.ts";
export { fakeProvider, type FakeProvider, type FakeRound, type FakeScript } from "./fake.ts";
export { checkApiKey, keyFailure, KEY_SENTENCES, type KeyCheckOptions } from "./api-key.ts";
export {
  addUsage,
  ANTHROPIC_API,
  emptyUsage,
  startKeyProxy,
  type ApiUsage,
  type KeyProxy,
  type ProxyReport,
  type UpstreamError,
} from "./key-proxy.ts";
export { compareVersions, minimalEnv } from "./process.ts";
export type {
  AgentCredential,
  AgentEvent,
  AgentFailure,
  AgentFailureKind,
  AgentProvider,
  AgentSession,
  AllowedCommand,
  CheckResult,
  ProviderName,
  RoundResult,
  SessionOptions,
  StopReason,
  ToolMode,
  ToolServer,
  Usage,
} from "./types.ts";

import { claudeProvider } from "./claude.ts";
import { copilotProvider } from "./copilot.ts";
import type { AgentProvider, ProviderName } from "./types.ts";

/** The real provider of this name, on the person's own login. */
export function provider(name: ProviderName): AgentProvider {
  return name === "claude" ? claudeProvider() : copilotProvider();
}
