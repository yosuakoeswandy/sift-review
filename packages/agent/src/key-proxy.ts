// A proxy on the loopback address that holds an Anthropic API key for the
// length of one round, so that the agent tool never sees the key. The tool is
// given the proxy's address and a secret made for the round; the proxy
// accepts only that secret and forwards each request to the API with the real
// key. It reads the token counts the API reports as they pass, and the errors
// the API answers with, so that a failure of the key reads as one.

import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { request as httpsRequest } from "node:https";
import type { AddressInfo } from "node:net";
import { StringDecoder } from "node:string_decoder";

/** Where Claude Code sends its requests when nothing else is set. */
export const ANTHROPIC_API = "https://api.anthropic.com";

/** Token counts as the API itself reported them, added up over the requests. */
export interface ApiUsage {
  /** Answers to `POST /v1/messages`. */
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

export interface ProxyReport {
  usage: ApiUsage;
  errors: UpstreamError[];
  /** Requests refused because they did not carry the round's secret. */
  refused: number;
}

export interface KeyProxy {
  /** For the tool's `ANTHROPIC_BASE_URL`. */
  url: string;
  /** For the tool's `ANTHROPIC_API_KEY`. Valid until `close`. */
  secret: string;
  /** Stop accepting the secret and return what passed through. */
  close(): Promise<ProxyReport>;
}

export interface KeyProxyOptions {
  key: string;
  /** The API's address. Tests point it at a stand-in. */
  upstream?: string;
}

/** Headers that belong to one connection and are not forwarded. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
]);

/** An error body is read for its type; anything longer is not an error body. */
const ERROR_BODY_LIMIT = 16 * 1024;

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

/** Start a proxy for one round. */
export async function startKeyProxy(options: KeyProxyOptions): Promise<KeyProxy> {
  const upstream = new URL(options.upstream ?? ANTHROPIC_API);
  const send = upstream.protocol === "http:" ? httpRequest : httpsRequest;
  const secret = `sift-run-${randomBytes(24).toString("hex")}`;
  const usage = emptyUsage();
  const errors: UpstreamError[] = [];
  let refused = 0;
  let open = true;

  const server = createServer((req, res) => {
    // Claude Code checks that it can connect before it starts, without a key.
    if (req.method === "HEAD" && pathOf(req.url) === "/api/hello") {
      res.writeHead(200).end();
      return;
    }
    if (!open || !matches(givenKey(req.headers), secret)) {
      refused++;
      reply(res, 401, "authentication_error", "This proxy accepts only the secret of its run.");
      req.resume();
      return;
    }

    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined || HOP_BY_HOP.has(name)) continue;
      if (name === "host" || name === "authorization" || name === "x-api-key") continue;
      headers[name] = value;
    }
    headers["x-api-key"] = options.key;
    headers.host = upstream.host;
    // Uncompressed, so that the token counts can be read as they pass.
    headers["accept-encoding"] = "identity";

    const basePath = upstream.pathname.replace(/\/$/, "");
    const forwarded = send(
      {
        protocol: upstream.protocol,
        hostname: upstream.hostname,
        port: upstream.port || undefined,
        path: basePath + (req.url ?? "/"),
        method: req.method,
        headers,
      },
      (answer) => {
        const status = answer.statusCode ?? 502;
        const out: Record<string, string | string[]> = {};
        for (const [name, value] of Object.entries(answer.headers)) {
          if (value !== undefined && !HOP_BY_HOP.has(name)) out[name] = value;
        }
        res.writeHead(status, out);
        if (status >= 400) {
          readError(answer, (type) => errors.push({ status, type }));
        } else if (req.method === "POST" && pathOf(req.url) === "/v1/messages") {
          countUsage(answer, (counted) => Object.assign(usage, addUsage(usage, counted)));
        }
        answer.pipe(res);
      },
    );
    let abandoned = false;
    forwarded.on("error", () => {
      if (abandoned) return;
      errors.push({ status: 502, type: "proxy_error" });
      if (!res.headersSent) {
        reply(res, 502, "api_error", "Sift could not reach the Anthropic API.");
      } else {
        res.destroy();
      }
    });
    // The round ended, or the tool gave up on the request: stop the API's
    // answer too, so that the key is not charged for output no one reads.
    res.on("close", () => {
      if (res.writableFinished) return;
      abandoned = true;
      forwarded.destroy();
    });
    req.pipe(forwarded);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    secret,
    close: () => {
      open = false;
      return new Promise((resolve) => {
        server.close(() => resolve({ usage: { ...usage }, errors: [...errors], refused }));
        server.closeAllConnections();
      });
    },
  };
}

function pathOf(url: string | undefined): string {
  return (url ?? "/").split("?")[0] ?? "/";
}

function givenKey(headers: IncomingHttpHeaders): string {
  const key = headers["x-api-key"];
  if (typeof key === "string") return key;
  const auth = headers.authorization;
  return typeof auth === "string" ? auth.replace(/^Bearer\s+/i, "") : "";
}

function matches(given: string, secret: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

function reply(res: ServerResponse, status: number, type: string, message: string): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify({ type: "error", error: { type, message } }));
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

function readError(answer: IncomingMessage, done: (type: string | null) => void): void {
  let body = "";
  answer.setEncoding("utf8");
  answer.on("data", (chunk: string) => {
    if (body.length < ERROR_BODY_LIMIT) body += chunk;
  });
  answer.on("end", () => {
    try {
      done(errorType(JSON.parse(body)));
    } catch {
      done(null);
    }
  });
}

/**
 * Read the token counts from an answer to `POST /v1/messages`: from the
 * events of a stream, or from the one JSON body of an answer that is not one.
 */
function countUsage(answer: IncomingMessage, done: (usage: ApiUsage) => void): void {
  const streamed = String(answer.headers["content-type"] ?? "").includes("text/event-stream");
  const counted = { ...emptyUsage(), requests: 1 };
  let pending = "";
  let body = "";
  const take = (u: Record<string, unknown> | undefined) => {
    if (!u) return;
    const n = (key: string) => (typeof u[key] === "number" ? u[key] : null);
    const input = n("input_tokens");
    const output = n("output_tokens");
    const read = n("cache_read_input_tokens");
    const write = n("cache_creation_input_tokens");
    if (input !== null) counted.inputTokens = input;
    if (output !== null) counted.outputTokens = output;
    if (read !== null) counted.cacheReadTokens = read;
    if (write !== null) counted.cacheWriteTokens = write;
  };
  const line = (text: string) => {
    // Only message_start and message_delta carry counts; skip parsing the rest.
    if (!text.startsWith("data:") || !text.includes('"message_')) return;
    try {
      const event = JSON.parse(text.slice(5).trim()) as {
        type?: string;
        message?: { usage?: Record<string, unknown> };
        usage?: Record<string, unknown>;
      };
      if (event.type === "message_start") take(event.message?.usage);
      if (event.type === "message_delta") take(event.usage);
    } catch {
      // Not an event of the stream.
    }
  };
  // Decoded here only, so the bytes piped on to the tool are passed untouched.
  const decoder = new StringDecoder("utf8");
  answer.on("data", (bytes: Buffer) => {
    const chunk = decoder.write(bytes);
    if (!streamed) {
      body += chunk;
      return;
    }
    pending += chunk;
    let start = 0;
    let newline = pending.indexOf("\n");
    while (newline >= 0) {
      line(pending.slice(start, newline).trim());
      start = newline + 1;
      newline = pending.indexOf("\n", start);
    }
    pending = pending.slice(start);
  });
  let counting = true;
  answer.on("end", () => {
    if (streamed) line(pending.trim());
    else {
      try {
        take((JSON.parse(body) as { usage?: Record<string, unknown> }).usage);
      } catch {
        // Not JSON: nothing to count.
      }
    }
    counting = false;
    done(counted);
  });
  // A stream stopped part way still cost what its events reported so far.
  answer.on("close", () => {
    if (!counting) return;
    counting = false;
    done(counted);
  });
}
