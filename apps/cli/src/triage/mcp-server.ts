// A small MCP server over HTTP on the loopback address, inside the Sift
// process. A triage run starts one for the agent tool and closes it when the
// run ends. It speaks the part of the protocol a tool server needs:
// initialize, ping, tools/list and tools/call, each answered as one JSON
// response (the protocol's Streamable HTTP transport without streams).
//
// It also answers the agent tool's PreToolUse hook, at its own path: whether a
// call of a built-in tool may run.
//
// Only the agent tool of that run can call it: every request must carry a
// secret made for the run, name the server's own address as its host, and
// come from no web page.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** Thrown by a tool to answer with an error the agent reads, instead of failing the call. */
export class ToolRefusal extends Error {
  override name = "ToolRefusal";
}

export interface McpTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  inputSchema: Record<string, unknown>;
  /** The text to answer with. A `ToolRefusal` becomes an error answer with its message. */
  call(args: Record<string, unknown>, signal: AbortSignal): Promise<string> | string;
}

export interface McpCall {
  tool: string;
  args: Record<string, unknown>;
  /** The error the agent was given, if the call was refused or failed. */
  error: string | null;
}

export interface McpServerOptions {
  /** Reported to the client as the server's name. */
  name: string;
  tools: McpTool[];
  /** Each tool call, after it is answered. */
  onCall?: (call: McpCall) => void;
  /** Whether a built-in tool's call may run, asked by a PreToolUse hook. Without it there is no hook address. */
  preToolUse?: (
    tool: unknown,
    input: unknown,
  ) => { allow: true } | { allow: false; reason: string };
}

export interface RunningMcpServer {
  /** The address to put in the agent tool's MCP configuration. */
  url: string;
  /** Headers every request must carry. */
  headers: Record<string, string>;
  /** The address of the PreToolUse hook; null without `preToolUse`. */
  hookUrl: string | null;
  close(): Promise<void>;
}

const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY = 1024 * 1024;
const PATH = "/mcp";
const HOOK_PATH = "/hook";

interface Message {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

export async function startMcpServer(options: McpServerOptions): Promise<RunningMcpServer> {
  const secret = randomBytes(32).toString("base64url");
  const expected = Buffer.from(`Bearer ${secret}`);
  const tools = new Map(options.tools.map((tool) => [tool.name, tool]));
  const closing = new AbortController();
  let host = "";

  const authorised = (req: IncomingMessage): boolean => {
    const given = Buffer.from(req.headers.authorization ?? "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  };

  const answer = async (message: Message): Promise<object | null> => {
    const id = message.id;
    const isRequest = id !== undefined && id !== null;
    const method = typeof message.method === "string" ? message.method : "";
    if (!isRequest) return null; // A notification or a response: nothing to answer.
    const ok = (result: object) => ({ jsonrpc: "2.0", id, result });
    const error = (code: number, text: string) => ({
      jsonrpc: "2.0",
      id,
      error: { code, message: text },
    });
    const params = (
      message.params && typeof message.params === "object" ? message.params : {}
    ) as Record<string, unknown>;

    switch (method) {
      case "initialize": {
        const asked = params.protocolVersion;
        const version =
          typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked)
            ? asked
            : PROTOCOL_VERSIONS[1];
        return ok({
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: options.name, version: "1.0.0" },
        });
      }
      case "ping":
        return ok({});
      case "tools/list":
        return ok({
          tools: options.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
            annotations: { readOnlyHint: true, openWorldHint: false },
          })),
        });
      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        const tool = tools.get(name);
        if (!tool) return error(-32602, `Unknown tool: ${name}`);
        const raw = params.arguments;
        const args = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<
          string,
          unknown
        >;
        let text: string;
        let failed: string | null = null;
        try {
          text = await tool.call(args, closing.signal);
        } catch (thrown) {
          failed =
            thrown instanceof ToolRefusal
              ? thrown.message
              : `The tool failed: ${thrown instanceof Error ? thrown.message : String(thrown)}`;
          text = failed;
        }
        options.onCall?.({ tool: name, args, error: failed });
        return ok({ content: [{ type: "text", text }], isError: failed !== null });
      }
      default:
        return error(-32601, `Method not found: ${method}`);
    }
  };

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const send = (status: number, body?: object) => {
      if (body === undefined) {
        res.writeHead(status).end();
        return;
      }
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    };
    // Another host name could be a web page that rebound a name to this address;
    // an Origin header means a browser sent the request.
    if (req.headers.host !== host || req.headers.origin !== undefined) return send(403);
    if (!authorised(req)) return send(401);
    const pathname = new URL(req.url ?? "/", `http://${host}`).pathname;
    const isHook = pathname === HOOK_PATH && options.preToolUse !== undefined;
    if (pathname !== PATH && !isHook) return send(404);
    // No server-sent streams and no sessions to end.
    if (req.method !== "POST") return send(405);

    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > MAX_BODY) return send(413);
      chunks.push(chunk as Buffer);
    }
    let body: unknown;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      if (isHook) return send(200, hookAnswer({ allow: false, reason: "Sift: unreadable call." }));
      return send(400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
    }
    if (isHook && options.preToolUse) {
      const call = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
      return send(200, hookAnswer(options.preToolUse(call.tool_name, call.tool_input)));
    }
    const messages = (Array.isArray(body) ? body : [body]) as Message[];
    const answers = (await Promise.all(messages.map(answer))).filter((a) => a !== null);
    if (answers.length === 0) return send(202);
    send(200, Array.isArray(body) ? answers : answers[0]);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  host = `127.0.0.1:${port}`;

  return {
    url: `http://${host}${PATH}`,
    headers: { Authorization: `Bearer ${secret}` },
    hookUrl: options.preToolUse ? `http://${host}${HOOK_PATH}` : null,
    async close() {
      closing.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** A PreToolUse hook's answer: nothing to add when allowed, so the permission rules still decide. */
function hookAnswer(verdict: { allow: true } | { allow: false; reason: string }): object {
  if (verdict.allow) return {};
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: verdict.reason,
    },
  };
}
