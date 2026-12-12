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
  apiFailure,
  CLAUDE_API_DEFAULT_MODEL,
  claudeApiProvider,
  COMPACT_ABOVE_TOKENS,
  type ClaudeApiOptions,
} from "./claude-api.ts";
export {
  isLongPrompt,
  MODEL_PRICES,
  promptTokens,
  requestCost,
  type ModelPrices,
  type RequestTokens,
  type TokenPrices,
} from "./prices.ts";
export {
  COPILOT_DEFAULT_MODEL,
  copilotArgs,
  copilotProvider,
  type CopilotOptions,
} from "./copilot.ts";
export {
  landlockBoundary,
  noBoundary,
  runGrants,
  type Boundary,
  type BoundaryCheck,
  type BoundaryGrants,
} from "./boundary.ts";
export { fakeProvider, type FakeProvider, type FakeRound, type FakeScript } from "./fake.ts";
export {
  fakeAnthropic,
  type FakeAnswer,
  type FakeAnthropic,
  type FakeRequest,
  type FakeStep,
  type FakeToolCall,
} from "./fake-anthropic.ts";
export { checkApiKey, keyFailure } from "./api-key.ts";
export { addUsage, emptyUsage, startKeyProxy, type ApiUsage, type KeyProxy } from "./key-proxy.ts";
export { compareVersions, minimalEnv } from "./process.ts";
export type {
  AgentCredential,
  AgentEvent,
  AgentFailure,
  AgentFailureKind,
  AgentProvider,
  AgentSession,
  AgentTool,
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

import { claudeApiProvider } from "./claude-api.ts";
import { claudeProvider } from "./claude.ts";
import { copilotProvider } from "./copilot.ts";
import type { AgentProvider, ProviderName } from "./types.ts";

/** Every provider's name, for settings and options that take one. */
export const PROVIDER_NAMES = [
  "claude",
  "copilot",
  "claude-api",
] as const satisfies readonly ProviderName[];

/**
 * The real provider of this name: an agent tool on the person's own login, or
 * the Anthropic API with the key in `ANTHROPIC_API_KEY`.
 */
export function provider(name: ProviderName, env: NodeJS.ProcessEnv = process.env): AgentProvider {
  switch (name) {
    case "claude":
      return claudeProvider();
    case "copilot":
      return copilotProvider();
    case "claude-api": {
      const key = env.ANTHROPIC_API_KEY?.trim();
      return claudeApiProvider({ credential: key ? { kind: "api-key", key } : null });
    }
  }
}
