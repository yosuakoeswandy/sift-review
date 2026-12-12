// The Anthropic API key of the `claude-api` provider: checking it, the
// sentences for its failures, and the token counts the API reports.

import type { AgentFailure } from "./types.ts";

/** The Anthropic API's address. */
export const ANTHROPIC_API = "https://api.anthropic.com";

/** Token counts as the API itself reported them, added up over the requests. */
export interface ApiUsage {
  /** Requests the model answered. */
  requests: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/** An error the API answered with. */
export interface UpstreamError {
  status: number;
  /** The API's own error type, such as `authentication_error`. */
  type: string | null;
}

export function emptyUsage(): ApiUsage {
  return { requests: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
}

export function addUsage(a: ApiUsage, b: ApiUsage): ApiUsage {
  return {
    requests: a.requests + b.requests,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
  };
}

/** The `error.type` of an API error body. A low balance comes back as an invalid request. */
export function errorType(body: unknown): string | null {
  const error = (body as { error?: { type?: unknown; message?: unknown } } | null)?.error;
  if (!error || typeof error.type !== "string") return null;
  if (typeof error.message === "string" && /credit balance/i.test(error.message)) {
    return "billing_error";
  }
  return error.type;
}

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
