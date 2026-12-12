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
  USD_PER_AI_CREDIT,
  requestCost,
  type ModelPrices,
  type RequestTokens,
  type TokenPrices,
} from "./prices.ts";
export {
  COPILOT_SDK_DEFAULT_MODEL,
  COPILOT_SDK_MAX_RUN_MINUTES,
  COPILOT_SDK_VERSION,
  copilotCostUsd,
  copilotEffort,
  copilotSdkProvider,
  type CopilotSdk,
  type CopilotSdkClient,
  type CopilotSdkEvent,
  type CopilotSdkModelProvider,
  type CopilotSdkOptions,
  type CopilotSdkSession,
  type CopilotSdkTool,
} from "./copilot-sdk.ts";
export {
  COPILOT_DEFAULT_MODEL,
  copilotArgs,
  copilotProvider,
  type CopilotOptions,
} from "./copilot.ts";
export { fakeProvider, type FakeProvider, type FakeRound, type FakeScript } from "./fake.ts";
export {
  fakeCopilot,
  type FakeCopilot,
  type FakeCopilotOptions,
  type FakeCopilotRound,
  type FakeCopilotTurn,
} from "./fake-copilot.ts";
export {
  fakeAnthropic,
  type FakeAnswer,
  type FakeAnthropic,
  type FakeRequest,
  type FakeStep,
  type FakeToolCall,
} from "./fake-anthropic.ts";
export { addUsage, checkApiKey, emptyUsage, keyFailure, type ApiUsage } from "./api-key.ts";
export { compareVersions, minimalEnv } from "./process.ts";
export { DEFAULT_EFFORT, EFFORT_LEVELS, isEffort } from "./types.ts";
export type {
  AgentCredential,
  AgentEvent,
  CredentialKind,
  Effort,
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
import { copilotSdkProvider } from "./copilot-sdk.ts";
import { copilotProvider } from "./copilot.ts";
import type { AgentProvider, ProviderName } from "./types.ts";

/** Every provider's name, for settings and options that take one. */
export const PROVIDER_NAMES = [
  "claude",
  "copilot",
  "claude-api",
  "copilot-sdk",
] as const satisfies readonly ProviderName[];

/**
 * The real provider of this name: an agent tool on the person's own login, the
 * Anthropic API with the key in `ANTHROPIC_API_KEY`, or Copilot through its
 * SDK with the token in `COPILOT_GITHUB_TOKEN`.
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
    case "copilot-sdk":
      return copilotSdkProvider({ token: env.COPILOT_GITHUB_TOKEN?.trim() || null, env });
  }
}
