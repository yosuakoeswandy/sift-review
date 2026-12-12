// A stand-in for an OpenAI-compatible model endpoint, on the loopback address,
// that the Copilot runtime is pointed at in place of Copilot's models. It
// records every request, with the exact tools the runtime offered, and answers
// from a script: a model that can be made to call any tool by name, offered or
// not. It spends nothing and reaches no network.

import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** One answer: text, or calls of tools by name. */
export type FakeModelStep = { text: string } | { toolCalls: { name: string; args: unknown }[] };

export interface FakeModelRequest {
  url: string;
  body: Record<string, unknown> | null;
  /** The body as it came, to look for text in it. */
  raw: string;
}

export interface FakeModel {
  /** For the session's provider: `<url>/v1`. */
  url: string;
  requests: FakeModelRequest[];
  /** The requests for a completion, in order. */
  chats(): FakeModelRequest[];
  close(): Promise<void>;
}

/** Start it. The script's answers go to completion requests in order; then "done". */
export async function startFakeModel(script: FakeModelStep[]): Promise<FakeModel> {
  const requests: FakeModelRequest[] = [];
  let chat = 0;
  const server = createServer((req, res) => {
    let raw = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => (raw += chunk));
    req.on("end", () => {
      let body: Record<string, unknown> | null = null;
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        // Not JSON: kept as it came.
      }
      requests.push({ url: req.url ?? "", body, raw });
      if (!req.url?.includes("chat/completions")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ object: "list", data: [{ id: "fake-model", object: "model" }] }));
        return;
      }
      const index = chat++;
      answer(res, script[index] ?? { text: "done" }, index, body?.stream === true);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/v1`,
    requests,
    chats: () => requests.filter((request) => request.url.includes("chat/completions")),
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function answer(res: ServerResponse, step: FakeModelStep, index: number, stream: boolean): void {
  const id = `chatcmpl-${index}`;
  const usage = { prompt_tokens: 1000, completion_tokens: 10, total_tokens: 1010 };
  const message =
    "toolCalls" in step
      ? {
          role: "assistant",
          content: null,
          tool_calls: step.toolCalls.map((call, k) => ({
            index: k,
            id: `call_${index}_${k}`,
            type: "function",
            function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
          })),
        }
      : { role: "assistant", content: step.text };
  const finish = "toolCalls" in step ? "tool_calls" : "stop";
  if (!stream) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id,
        object: "chat.completion",
        model: "fake-model",
        usage,
        choices: [{ index: 0, finish_reason: finish, message }],
      }),
    );
    return;
  }
  const base = { id, object: "chat.completion.chunk", created: 0, model: "fake-model" };
  const chunks = [
    { ...base, choices: [{ index: 0, delta: message, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: finish }] },
    { ...base, choices: [], usage },
  ];
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
}
