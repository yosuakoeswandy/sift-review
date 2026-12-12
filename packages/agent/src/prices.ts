// List prices of the Anthropic API, for the provider that calls it without an
// agent tool: nothing prints a cost estimate there, so Sift computes one from
// the token counts the API reports. Dollars per million tokens, as published
// at https://platform.claude.com/docs/en/about-claude/pricing on 2026-12-09.
//
// A model that is not in this table cannot be used by that provider: a run
// whose cost is unknown would not count toward a day's money limit. Every
// model here must take the effort levels low, medium and high
// (`output_config.effort`), which the provider always sends.

/** Dollars per million tokens, by kind of token. */
export interface TokenPrices {
  input: number;
  /** Written to the cache for five minutes. */
  cacheWrite5m: number;
  /** Written to the cache for an hour. */
  cacheWrite1h: number;
  cacheRead: number;
  output: number;
}

export interface ModelPrices extends TokenPrices {
  /** The prices of a request whose prompt is longer than `over` tokens, when they differ. */
  longPrompt?: TokenPrices & { over: number };
}

export const MODEL_PRICES: Readonly<Record<string, ModelPrices>> = {
  "claude-haiku-5-5": {
    input: 0.1,
    cacheWrite5m: 0.125,
    cacheWrite1h: 0.2,
    cacheRead: 0.01,
    output: 0.5,
    longPrompt: {
      over: 100_000,
      input: 0.5,
      cacheWrite5m: 0.625,
      cacheWrite1h: 1,
      cacheRead: 0.05,
      output: 2.5,
    },
  },
  "claude-sonnet-5-5": {
    input: 2,
    cacheWrite5m: 2.5,
    cacheWrite1h: 4,
    cacheRead: 0.1,
    output: 10,
  },
  "claude-opus-5-5": { input: 4, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2, output: 20 },
  "claude-opus-5": { input: 5, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5, output: 25 },
  "claude-fable-5-2": { input: 8, cacheWrite5m: 10, cacheWrite1h: 16, cacheRead: 0.2, output: 40 },
};

/** The tokens of one request to the model, as the API counts them. */
export interface RequestTokens {
  /** Input that was neither read from the cache nor written to it. */
  input: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
  output: number;
}

/** The length of a request's prompt: all of its input, cached or not. */
export function promptTokens(tokens: RequestTokens): number {
  return tokens.input + tokens.cacheWrite5m + tokens.cacheWrite1h + tokens.cacheRead;
}

/** Whether a request is billed at the model's prices for long prompts. */
export function isLongPrompt(prices: ModelPrices, tokens: RequestTokens): boolean {
  return prices.longPrompt !== undefined && promptTokens(tokens) > prices.longPrompt.over;
}

/**
 * What one request costs at list prices, in dollars. Each request is priced
 * by its own prompt length, whatever part of it was a cache hit.
 */
export function requestCost(prices: ModelPrices, tokens: RequestTokens): number {
  const rates: TokenPrices =
    prices.longPrompt && isLongPrompt(prices, tokens) ? prices.longPrompt : prices;
  return (
    (tokens.input * rates.input +
      tokens.cacheWrite5m * rates.cacheWrite5m +
      tokens.cacheWrite1h * rates.cacheWrite1h +
      tokens.cacheRead * rates.cacheRead +
      tokens.output * rates.output) /
    1_000_000
  );
}

/**
 * What one GitHub AI credit costs, in dollars: the price GitHub bills for a
 * credit (https://docs.github.com/en/billing, AI credits, as of 2026-12-11).
 * The Copilot SDK provider reports each model call's credits in billionths
 * (`totalNanoAiu`). GitHub's own SDK documentation says to check that this
 * matches current billing before relying on it.
 */
export const USD_PER_AI_CREDIT = 0.01;
