// The deployment's Anthropic API key: checking it, and the sentences for its
// failures. `claude auth status` cannot check a key (it reports any value as
// signed in), so Sift asks the API itself.

import { ANTHROPIC_API, errorType, type UpstreamError } from "./key-proxy.ts";
import type { AgentFailure } from "./types.ts";

export const KEY_SENTENCES = {
  wrong:
    "The Anthropic API key was refused: it is wrong, revoked or disabled. Set a valid key in ANTHROPIC_API_KEY and start Sift again.",
  forbidden:
    "The Anthropic API key may not use the API it needs. Check the key's organization and workspace in the Claude Console.",
  credit:
    "The Anthropic API key's organization is out of credit. Add credit in the Claude Console, then run the triage again.",
  rateLimited:
    "The Anthropic API key is over its rate limit. Wait a minute, then run the triage again.",
} as const;

/** The failure an error of the API means for the key; null when it is not the key's. */
export function keyFailure(error: UpstreamError): AgentFailure | null {
  const { status, type } = error;
  if (status === 401 || type === "authentication_error") {
    return { kind: "api-key", message: KEY_SENTENCES.wrong };
  }
  if (status === 402 || type === "billing_error") {
    return { kind: "api-key", message: KEY_SENTENCES.credit };
  }
  if (status === 403 || type === "permission_error") {
    return { kind: "api-key", message: KEY_SENTENCES.forbidden };
  }
  // A limit that passes, like a subscription's, so not a fault of the key.
  if (status === 429 || type === "rate_limit_error") {
    return { kind: "usage-limit", message: KEY_SENTENCES.rateLimited };
  }
  return null;
}

export interface KeyCheckOptions {
  upstream?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Ask the API whether it takes the key, with a request that costs nothing
 * (listing one model). Null when it does.
 */
export async function checkApiKey(
  key: string,
  options: KeyCheckOptions = {},
): Promise<AgentFailure | null> {
  const base = (options.upstream ?? ANTHROPIC_API).replace(/\/$/, "");
  const doFetch = options.fetch ?? fetch;
  let answer: Response;
  try {
    answer = await doFetch(`${base}/v1/models?limit=1`, {
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
  } catch {
    return {
      kind: "agent-error",
      message: "Sift could not reach the Anthropic API to check the key. Check the connection.",
    };
  }
  // A rate limit comes after the key was accepted.
  if (answer.ok || answer.status === 429) return null;
  let type: string | null = null;
  try {
    type = errorType(await answer.json());
  } catch {
    // No JSON body: the status says enough.
  }
  return (
    keyFailure({ status: answer.status, type }) ?? {
      kind: "agent-error",
      message: `The Anthropic API answered the key check with status ${answer.status}. Try again later.`,
    }
  );
}
