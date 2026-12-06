// A stand-in for the Anthropic API on the loopback address. Records each
// request and answers with whatever the test set.

import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";

export interface SeenRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export interface Answer {
  status: number;
  headers?: Record<string, string>;
  body: string;
}

export interface FakeApi {
  url: string;
  seen: SeenRequest[];
  answer: (request: SeenRequest) => Answer;
  close(): Promise<void>;
}

export async function startFakeApi(answer: FakeApi["answer"]): Promise<FakeApi> {
  const api: FakeApi = { url: "", seen: [], answer, close: () => Promise.resolve() };
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (body += chunk));
    req.on("end", () => {
      const seen = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body };
      api.seen.push(seen);
      const out = api.answer(seen);
      res.writeHead(out.status, { "content-type": "application/json", ...out.headers });
      res.end(out.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  api.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  api.close = () =>
    new Promise((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  return api;
}

/** A streamed answer to `POST /v1/messages`, as the API sends it. */
export function streamedMessage(usage: {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}): Answer {
  const events = [
    {
      type: "message_start",
      message: {
        model: "claude-haiku-5-5",
        usage: {
          input_tokens: usage.input,
          cache_creation_input_tokens: usage.cacheWrite,
          cache_read_input_tokens: usage.cacheRead,
          output_tokens: 1,
        },
      },
    },
    { type: "content_block_delta", delta: { type: "text_delta", text: "Hi" } },
    { type: "message_delta", usage: { output_tokens: usage.output } },
    { type: "message_stop" },
  ];
  return {
    status: 200,
    headers: { "content-type": "text/event-stream" },
    body: events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join(""),
  };
}

export function apiError(status: number, type: string, message = "no"): Answer {
  return { status, body: JSON.stringify({ type: "error", error: { type, message } }) };
}
