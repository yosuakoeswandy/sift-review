// The key proxy against a stand-in for the API: the real key goes upstream,
// only the round's secret is accepted, and token counts and errors are read
// as they pass.

import { afterEach, describe, expect, it } from "vitest";
import { checkApiKey, keyFailure, startKeyProxy, type KeyProxy } from "../src/index.ts";
import { apiError, startFakeApi, streamedMessage, type FakeApi } from "./fake-api.ts";

const KEY = "sk-ant-api03-the-real-key";

let api: FakeApi | null = null;
let proxy: KeyProxy | null = null;

afterEach(async () => {
  await proxy?.close();
  await api?.close();
  proxy = null;
  api = null;
});

describe("the key proxy", () => {
  it("forwards with the real key, and counts the tokens of a streamed answer", async () => {
    api = await startFakeApi(() =>
      streamedMessage({ input: 12, cacheWrite: 300, cacheRead: 4000, output: 55 }),
    );
    proxy = await startKeyProxy({ key: KEY, upstream: api.url });
    expect(proxy.secret).not.toContain(KEY);
    expect(proxy.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    for (let i = 0; i < 2; i++) {
      const answer = await fetch(`${proxy.url}/v1/messages?beta=true`, {
        method: "POST",
        headers: {
          "x-api-key": proxy.secret,
          "anthropic-version": "2023-06-01",
          "anthropic-beta": "some-feature",
          "accept-encoding": "gzip",
        },
        body: JSON.stringify({ model: "claude-haiku-5-5" }),
      });
      expect(answer.status).toBe(200);
      expect(await answer.text()).toContain("message_stop");
    }

    const [first] = api.seen;
    expect(first?.url).toBe("/v1/messages?beta=true");
    expect(first?.headers["x-api-key"]).toBe(KEY);
    expect(first?.headers["anthropic-version"]).toBe("2023-06-01");
    expect(first?.headers["anthropic-beta"]).toBe("some-feature");
    expect(first?.headers["accept-encoding"]).toBe("identity");
    expect(first?.headers.authorization).toBeUndefined();
    expect(first?.body).toBe('{"model":"claude-haiku-5-5"}');

    const report = await proxy.close();
    proxy = null;
    expect(report.usage).toEqual({
      requests: 2,
      inputTokens: 24,
      outputTokens: 110,
      cacheReadTokens: 8000,
      cacheWriteTokens: 600,
    });
    expect(report.errors).toEqual([]);
  });

  it("takes the secret as a bearer token too", async () => {
    api = await startFakeApi(() => ({ status: 200, body: '{"usage":{"input_tokens":3}}' }));
    proxy = await startKeyProxy({ key: KEY, upstream: api.url });
    const answer = await fetch(`${proxy.url}/v1/messages`, {
      method: "POST",
      headers: { authorization: `Bearer ${proxy.secret}` },
      body: "{}",
    });
    expect(answer.status).toBe(200);
    expect(api.seen[0]?.headers["x-api-key"]).toBe(KEY);
    const report = await proxy.close();
    proxy = null;
    expect(report.usage.inputTokens).toBe(3);
  });

  it("refuses any other key, and sends nothing upstream", async () => {
    api = await startFakeApi(() => ({ status: 200, body: "{}" }));
    proxy = await startKeyProxy({ key: KEY, upstream: api.url });
    for (const key of ["", "wrong", KEY, proxy.secret + "x"]) {
      const answer = await fetch(`${proxy.url}/v1/messages`, {
        method: "POST",
        headers: { "x-api-key": key },
        body: "{}",
      });
      expect(answer.status).toBe(401);
    }
    expect(api.seen).toEqual([]);
    const report = await proxy.close();
    proxy = null;
    expect(report.refused).toBe(4);
  });

  it("answers Claude Code's connection check without a key", async () => {
    api = await startFakeApi(() => ({ status: 500, body: "" }));
    proxy = await startKeyProxy({ key: KEY, upstream: api.url });
    const answer = await fetch(`${proxy.url}/api/hello`, { method: "HEAD" });
    expect(answer.status).toBe(200);
    expect(api.seen).toEqual([]);
  });

  it("stops taking the secret when it closes", async () => {
    api = await startFakeApi(() => ({ status: 200, body: "{}" }));
    proxy = await startKeyProxy({ key: KEY, upstream: api.url });
    const { url, secret } = proxy;
    await proxy.close();
    proxy = null;
    await expect(
      fetch(`${url}/v1/messages`, { method: "POST", headers: { "x-api-key": secret }, body: "{}" }),
    ).rejects.toThrow();
  });

  it("passes the API's errors through, and reports them", async () => {
    api = await startFakeApi(() => apiError(401, "authentication_error", "invalid x-api-key"));
    proxy = await startKeyProxy({ key: KEY, upstream: api.url });
    const answer = await fetch(`${proxy.url}/v1/messages`, {
      method: "POST",
      headers: { "x-api-key": proxy.secret },
      body: "{}",
    });
    expect(answer.status).toBe(401);
    expect(await answer.text()).toContain("authentication_error");
    const report = await proxy.close();
    proxy = null;
    expect(report.errors).toEqual([{ status: 401, type: "authentication_error" }]);
  });
});

describe("failures of the key", () => {
  it("has a sentence for a wrong key, no credit and a rate limit", () => {
    expect(keyFailure({ status: 401, type: "authentication_error" })?.message).toMatch(/refused/);
    expect(keyFailure({ status: 402, type: "billing_error" })?.message).toMatch(/out of credit/);
    expect(keyFailure({ status: 400, type: "billing_error" })?.message).toMatch(/out of credit/);
    expect(keyFailure({ status: 429, type: "rate_limit_error" })?.message).toMatch(/rate limit/);
    expect(keyFailure({ status: 403, type: "permission_error" })?.kind).toBe("api-key");
    expect(keyFailure({ status: 500, type: "api_error" })).toBeNull();
    expect(keyFailure({ status: 529, type: "overloaded_error" })).toBeNull();
  });

  it("checks the key with one request that costs nothing", async () => {
    api = await startFakeApi(() => ({ status: 200, body: '{"data":[]}' }));
    expect(await checkApiKey(KEY, { upstream: api.url })).toBeNull();
    expect(api.seen).toHaveLength(1);
    expect(api.seen[0]?.method).toBe("GET");
    expect(api.seen[0]?.url).toBe("/v1/models?limit=1");
    expect(api.seen[0]?.headers["x-api-key"]).toBe(KEY);
  });

  it("reads a refused key, and a low balance", async () => {
    api = await startFakeApi(() => apiError(401, "authentication_error"));
    expect(await checkApiKey(KEY, { upstream: api.url })).toMatchObject({
      kind: "api-key",
      message: expect.stringMatching(/refused/),
    });
    api.answer = () =>
      apiError(400, "invalid_request_error", "Your credit balance is too low to access the API.");
    expect((await checkApiKey(KEY, { upstream: api.url }))?.message).toMatch(/out of credit/);
  });

  it("says when the API cannot be reached", async () => {
    const failing = (() => Promise.reject(new Error("ECONNREFUSED"))) as unknown as typeof fetch;
    expect(await checkApiKey(KEY, { fetch: failing })).toMatchObject({
      kind: "agent-error",
      message: expect.stringMatching(/could not reach/),
    });
  });
});
