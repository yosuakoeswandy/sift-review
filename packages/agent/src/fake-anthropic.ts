// A stand-in for the Anthropic API as a `fetch`, for tests of the provider that
// calls the API and of everything around it. It plays scripted answers to
// `POST /v1/messages` as the API streams them, and reaches no network.

export interface FakeToolCall {
  name: string;
  input: unknown;
  /** The input as the model wrote it, when that is not the JSON of `input`: to send something unreadable. */
  rawInput?: string;
}

export interface FakeAnswer {
  /** Text the model writes before any tool call. */
  text?: string;
  calls?: FakeToolCall[];
  /** `tool_use` when there are calls, `end_turn` otherwise. */
  stop?: "end_turn" | "tool_use" | "refusal" | "max_tokens" | "model_context_window_exceeded";
  /** With `stop: "refusal"`. */
  refusal?: { category: string | null; explanation: string | null };
  /** Token counts of the request; small made-up ones by default. */
  usage?: { input?: number; cacheWrite?: number; cacheRead?: number; output?: number };
  /** Answer with an error of the API instead. */
  error?: { status: number; type: string; message?: string; headers?: Record<string, string> };
  /** Never answer: the request ends when it is aborted. */
  hang?: boolean;
  /** Break the connection instead of answering. */
  drop?: boolean;
  /**
   * The summary to give when the request asks for one (its `compaction`
   * parameter); null plays a summary that could not be written.
   */
  summary?: string | null;
}

export interface FakeRequest {
  method: string;
  /** Path and query, such as /v1/messages?beta=true. */
  path: string;
  headers: Record<string, string>;
  /** The JSON body; null without one. */
  body: Record<string, unknown> | null;
}

export type FakeStep = FakeAnswer | ((request: FakeRequest, index: number) => FakeAnswer);

export interface FakeAnthropic {
  fetch: typeof fetch;
  /** Every request, in order. */
  requests: FakeRequest[];
  /** The requests to `POST /v1/messages`. */
  messages(): FakeRequest[];
}

export interface FakeAnthropicOptions {
  /** One per request to `POST /v1/messages`; the last repeats. */
  steps: FakeStep[];
  /** The answer to the key check (`GET /v1/models`); 200 by default. */
  models?: { status: number; type?: string };
}

export function fakeAnthropic(options: FakeAnthropicOptions): FakeAnthropic {
  const requests: FakeRequest[] = [];
  const messages = () =>
    requests.filter((r) => r.method === "POST" && r.path.startsWith("/v1/messages"));

  const fake: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const text = request.method === "GET" || request.method === "HEAD" ? "" : await request.text();
    const seen: FakeRequest = {
      method: request.method,
      path: url.pathname + url.search,
      headers: Object.fromEntries(request.headers),
      body: text ? (JSON.parse(text) as Record<string, unknown>) : null,
    };
    requests.push(seen);

    if (seen.method === "GET" && url.pathname === "/v1/models") {
      const models = options.models ?? { status: 200 };
      return models.status === 200
        ? json(200, { data: [], has_more: false })
        : errorResponse(models.status, models.type ?? "authentication_error", "no");
    }
    if (seen.method !== "POST" || url.pathname !== "/v1/messages") {
      return errorResponse(404, "not_found_error", `No ${seen.method} ${url.pathname} here.`);
    }

    const index = messages().length - 1;
    const step = options.steps[Math.min(index, options.steps.length - 1)] ?? {};
    const answer = typeof step === "function" ? step(seen, index) : step;
    if (answer.hang) {
      return new Promise<Response>((_resolve, reject) => {
        // The caller's own signal, not the Request's: Node's Request follows the
        // caller's signal through a weak reference, so once the Request is
        // garbage-collected its signal never aborts and the request never ends.
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        if (!signal) return;
        const abort = () => reject(new DOMException("This operation was aborted", "AbortError"));
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      });
    }
    if (answer.drop) throw new TypeError("fetch failed");
    if (answer.error) {
      return errorResponse(
        answer.error.status,
        answer.error.type,
        answer.error.message ?? "no",
        answer.error.headers,
      );
    }
    const model = typeof seen.body?.model === "string" ? seen.body.model : "fake-model";
    return new Response(stream(answer, model, index, seen.body?.compaction !== undefined), {
      status: 200,
      headers: { "content-type": "text/event-stream", "request-id": `req_fake_${index}` },
    });
  };
  return { fetch: fake, requests, messages };
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function errorResponse(
  status: number,
  type: string,
  message: string,
  headers: Record<string, string> = {},
): Response {
  // Tells the SDK not to ask again, so a test of an error makes one request.
  return json(
    status,
    { type: "error", error: { type, message } },
    { "x-should-retry": "false", ...headers },
  );
}

/** The events of one streamed answer, as the API sends them. */
function stream(answer: FakeAnswer, model: string, index: number, summarize: boolean): string {
  const counts = {
    input_tokens: answer.usage?.input ?? 10,
    cache_creation_input_tokens: answer.usage?.cacheWrite ?? 0,
    cache_read_input_tokens: answer.usage?.cacheRead ?? 0,
    output_tokens: answer.usage?.output ?? 20,
  };
  const events: Record<string, unknown>[] = [];
  const block = (start: Record<string, unknown>, deltas: Record<string, unknown>[]) => {
    const at = events.filter((event) => event.type === "content_block_start").length;
    events.push({ type: "content_block_start", index: at, content_block: start });
    for (const delta of deltas) events.push({ type: "content_block_delta", index: at, delta });
    events.push({ type: "content_block_stop", index: at });
  };

  let stop: string;
  let usage: Record<string, unknown>;
  if (summarize) {
    // A request for a summary is answered with the summary alone, and reports
    // what it cost as a step of its own.
    const content = answer.summary === undefined ? "A summary." : answer.summary;
    block({ type: "compaction", content: null, encrypted_content: null }, [
      { type: "compaction_delta", content, encrypted_content: null },
    ]);
    stop = content === null ? "end_turn" : "compaction";
    usage = {
      input_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
      output_tokens: 0,
      iterations: [{ type: "compaction", cache_creation: null, ...counts }],
    };
  } else {
    if (answer.text) {
      block({ type: "text", text: "" }, [{ type: "text_delta", text: answer.text }]);
    }
    (answer.calls ?? []).forEach((call, n) => {
      const written = call.rawInput ?? JSON.stringify(call.input ?? {});
      const half = Math.ceil(written.length / 2);
      block(
        { type: "tool_use", id: `toolu_${index}_${n}`, name: call.name, input: {} },
        [written.slice(0, half), written.slice(half)]
          .filter((part) => part !== "")
          .map((part) => ({ type: "input_json_delta", partial_json: part })),
      );
    });
    stop = answer.stop ?? (answer.calls?.length ? "tool_use" : "end_turn");
    usage = counts;
  }

  const all = [
    {
      type: "message_start",
      message: {
        id: `msg_fake_${index}`,
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { ...usage, output_tokens: 1 },
      },
    },
    ...events,
    {
      type: "message_delta",
      delta: {
        stop_reason: stop,
        stop_sequence: null,
        ...(stop === "refusal"
          ? {
              stop_details: {
                type: "refusal",
                category: answer.refusal?.category ?? null,
                explanation: answer.refusal?.explanation ?? null,
              },
            }
          : {}),
      },
      usage,
    },
    { type: "message_stop" },
  ];
  return all
    .map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
}
