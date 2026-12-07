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
export {
  BOUNDARY_LAUNCHER,
  landlockBoundary,
  noBoundary,
  runGrants,
  type Boundary,
  type BoundaryCheck,
  type BoundaryGrants,
} from "./boundary.ts";
export { fakeProvider, type FakeProvider, type FakeRound, type FakeScript } from "./fake.ts";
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
