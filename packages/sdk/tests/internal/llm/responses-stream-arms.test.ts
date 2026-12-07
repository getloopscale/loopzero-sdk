/**
 * Characterisation of the five SSE arms of `ResponsesApiClient.stream` that nothing protected.
 *
 * WHY THIS FILE EXISTS, measured rather than assumed. Before touching the generator, each arm of
 * its dispatch was mutated in turn and the two existing responses suites re-run. Three arms killed
 * their mutant (text accumulation, reasoning-item capture, tool-call push). Five did not:
 *
 *   - `response.reasoning_summary_text.delta` / `response.reasoning_text.delta`
 *   - `response.function_call_arguments.delta` (the incremental argument accumulation)
 *   - `response.incomplete` → `max_tokens`
 *   - usage capture on the terminal event (input / reasoning / cache-read / cache-write tokens)
 *   - `response.failed` / `error` → an `error` event AND a typed throw
 *
 * The fourth of those is worth naming. `responses.test.ts:110` asserts in a comment that the
 * streamed argument deltas "are still exercised — the parsed `input` below can only be right if
 * they were accumulated". Deleting the accumulation leaves that suite fully green: the recorded
 * fixture repeats the complete arguments on the `output_item.done` event, so the deltas are dead
 * weight in that path. A comment claiming coverage that does not exist is worse than silence,
 * because it is what stops the next person from adding the test.
 *
 * These are SYNTHETIC streams, deliberately. The recorded fixtures are the right instrument for
 * "does the transport still match what the provider really sends"; they cannot cover a shape the
 * recordings do not contain, and a truncated or failed response is exactly such a shape.
 */
import { describe, expect, it } from "vitest";

import { LoopZeroAgentError, NetworkError, RateLimitError } from "../../../src/errors.js";
import { ResponsesApiClient } from "../../../src/internal/llm/responses.js";
import type { LlmEvent, LlmRequest } from "../../../src/internal/llm/types.js";

/** Serialises records into the `data: {...}` frames `parseSseStream` reads. */
const sse = (...events: unknown[]): string =>
  `${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}data: [DONE]\n\n`;

const replay = (body: string): typeof fetch =>
  (async () =>
    new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    })) as typeof fetch;

const REQUEST: LlmRequest = {
  model: "gpt-5.5",
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
};

async function drain(body: string) {
  const client = new ResponsesApiClient({ apiKey: "sk-test", fetch: replay(body) });
  const events: LlmEvent[] = [];
  const gen = client.stream(REQUEST, new AbortController().signal);
  let res = await gen.next();
  while (!res.done) {
    events.push(res.value);
    res = await gen.next();
  }
  return { events, finish: res.value };
}

describe("ResponsesApiClient.stream — the arms the golden fixtures do not reach", () => {
  it("emits a reasoning_delta for each reasoning chunk, and drops the empty ones", async () => {
    const { events } = await drain(
      sse(
        { type: "response.reasoning_summary_text.delta", delta: "think" },
        { type: "response.reasoning_text.delta", delta: "ing" },
        { type: "response.reasoning_text.delta", delta: "" },
        { type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } },
      ),
    );
    const reasoning = events.filter((e) => e.type === "reasoning_delta");
    expect(reasoning.map((e) => (e as { text: string }).text)).toEqual(["think", "ing"]);
    // Reasoning is streamed to the caller and is NOT part of the answer text.
    expect(events.some((e) => e.type === "text_delta")).toBe(false);
  });

  it("accumulates function-call arguments across deltas when the done event carries none", async () => {
    // The shape the recorded fixture hides: `output_item.done` without `arguments`, so the parsed
    // input can only come from the deltas. Delete the accumulation and this is the test that dies.
    const { finish } = await drain(
      sse(
        {
          type: "response.output_item.added",
          item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "get_weather" },
        },
        { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: '{"city":' },
        { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: '"Paris"}' },
        {
          type: "response.output_item.done",
          item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "get_weather" },
        },
        { type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } },
      ),
    );
    expect(finish.toolCalls).toHaveLength(1);
    expect(finish.toolCalls[0]?.input).toEqual({ city: "Paris" });
    expect(finish.stopReason).toBe("tool_use");
  });

  it("reports a truncated response as max_tokens, not as a normal end of turn", async () => {
    const { finish } = await drain(
      sse(
        { type: "response.output_text.delta", delta: "half a sen" },
        { type: "response.incomplete", response: { usage: { input_tokens: 9, output_tokens: 4 } } },
      ),
    );
    expect(finish.stopReason).toBe("max_tokens");
    expect(finish.text).toBe("half a sen");
  });

  it("carries every usage counter the terminal event reports, not only the two obvious ones", async () => {
    const { finish } = await drain(
      sse({
        type: "response.completed",
        response: {
          usage: {
            input_tokens: 11,
            output_tokens: 22,
            output_tokens_details: { reasoning_tokens: 7 },
            input_tokens_details: { cached_tokens: 3, cache_write_tokens: 5 },
          },
        },
      }),
    );
    // input_tokens INCLUDES both cache buckets; inputTokens is the uncached slice on every client.
    expect(finish.inputTokens).toBe(3);
    expect(finish.outputTokens).toBe(22);
    expect(finish.reasoningTokens).toBe(7);
    expect(finish.cacheReadTokens).toBe(3);
    expect(finish.cacheWriteTokens).toBe(5);
  });

  it("leaves inputTokens absent when the terminal event reports no input_tokens", async () => {
    // Subtracting the cache buckets must not invent a 0 for a field the provider never sent.
    const { finish } = await drain(
      sse({
        type: "response.completed",
        response: { usage: { output_tokens: 4, input_tokens_details: { cached_tokens: 2 } } },
      }),
    );
    expect(finish.inputTokens).toBeUndefined();
    expect(finish.cacheReadTokens).toBe(2);
  });

  it("floors inputTokens at 0 when the cache buckets exceed input_tokens", async () => {
    const { finish } = await drain(
      sse({
        type: "response.completed",
        response: {
          usage: { input_tokens: 4, output_tokens: 1, input_tokens_details: { cached_tokens: 9 } },
        },
      }),
    );
    expect(finish.inputTokens).toBe(0);
  });

  it("reports an in-stream failure as an error event AND a typed throw, never a silent finish", async () => {
    const client = new ResponsesApiClient({
      apiKey: "sk-test",
      fetch: replay(
        sse({ type: "response.failed", response: { error: { message: "upstream exploded" } } }),
      ),
    });
    const events: LlmEvent[] = [];
    const gen = client.stream(REQUEST, new AbortController().signal);
    await expect(
      (async () => {
        let res = await gen.next();
        while (!res.done) {
          events.push(res.value);
          res = await gen.next();
        }
      })(),
    ).rejects.toBeInstanceOf(LoopZeroAgentError);
    // The event is what a consumer streaming to a UI sees; the throw is what stops the loop. A
    // consumer needs both, so asserting only one would let the other be deleted.
    expect(events).toEqual([{ type: "error", message: "upstream exploded" }]);
  });

  it("carries the provider's words in the thrown error, and gives them to the consumer as an event", async () => {
    // The throw carries the mapped classification plus the provider's (redacted, capped) text, and
    // the yielded event carries the text too. Asserting both stops either from being deleted.
    // The shape the Codex backend sends: an `error` event carries its fields under `error`, not
    // under `response.error` (that is the `response.failed` shape).
    const body = sse({
      type: "error",
      sequence_number: 3,
      error: { message: "quota for org sk-leak-1234 exhausted", type: "server_error", param: null },
    });
    const client = new ResponsesApiClient({ apiKey: "sk-test", fetch: replay(body) });
    const events: LlmEvent[] = [];
    const gen = client.stream(REQUEST, new AbortController().signal);
    const thrown = await gen
      .next()
      .then(async (first) => {
        let res = first;
        while (!res.done) {
          events.push(res.value);
          res = await gen.next();
        }
        return undefined;
      })
      .catch((e: unknown) => e);

    expect(thrown).toBeInstanceOf(LoopZeroAgentError);
    expect((thrown as Error).message).toBe(
      "openai API error: server_error (HTTP 502): quota for org sk-leak-1234 exhausted",
    );
    expect((thrown as LoopZeroAgentError).code).toBe("openai_server_error");
    expect(events).toEqual([{ type: "error", message: "quota for org sk-leak-1234 exhausted" }]);
  });

  // Recorded from the Codex backend on 2026-12-04 (getloopscale/loopzero#27): the stream ends with an
  // `error` event and then a `response.failed` event, and the run stops at the first one.
  const OVERLOADED_ERROR_FRAME = {
    type: "error",
    sequence_number: 3,
    error: {
      message: "Our servers are currently overloaded. Please try again later.",
      type: "service_unavailable_error",
      param: null,
      code: "server_is_overloaded",
      headers: { "retry-after": "311", "retry-after-ms": "311000" },
    },
  };
  const OVERLOADED_FAILED_FRAME = {
    type: "response.failed",
    sequence_number: 4,
    response: {
      status: "failed",
      error: {
        type: "service_unavailable_error",
        code: "server_is_overloaded",
        message: "Our servers are currently overloaded. Please try again later.",
      },
    },
  };

  async function failureOf(body: string): Promise<{ thrown: unknown; events: LlmEvent[] }> {
    const client = new ResponsesApiClient({ apiKey: "sk-test", fetch: replay(body) });
    const events: LlmEvent[] = [];
    const gen = client.stream(REQUEST, new AbortController().signal);
    try {
      let res = await gen.next();
      while (!res.done) {
        events.push(res.value);
        res = await gen.next();
      }
    } catch (e: unknown) {
      return { thrown: e, events };
    }
    throw new Error("the stream finished without throwing");
  }

  it("keeps the provider message, code and retry-after of an overloaded `error` event, as a retryable 503", async () => {
    const { thrown, events } = await failureOf(
      sse(OVERLOADED_ERROR_FRAME, OVERLOADED_FAILED_FRAME),
    );

    expect(thrown).toBeInstanceOf(NetworkError);
    const error = thrown as LoopZeroAgentError;
    expect(error.message).toBe(
      "openai API error: server_error (HTTP 503): Our servers are currently overloaded. Please try again later. (server_is_overloaded)",
    );
    expect(error.isRetryable).toBe(true);
    expect(error.code).toBe("openai_server_error");
    expect(error.metadata?.statusCode).toBe(503);
    expect(error.metadata?.providerCode).toBe("server_is_overloaded");
    expect(error.metadata?.retryAfter).toBe(311);
    expect(events).toEqual([
      {
        type: "error",
        message:
          "Our servers are currently overloaded. Please try again later. (server_is_overloaded)",
      },
    ]);
  });

  it("reads the code of a `response.failed` event that arrives without a preceding `error` event", async () => {
    const { thrown } = await failureOf(sse(OVERLOADED_FAILED_FRAME));

    expect(thrown).toBeInstanceOf(NetworkError);
    const error = thrown as LoopZeroAgentError;
    expect(error.isRetryable).toBe(true);
    expect(error.metadata?.statusCode).toBe(503);
    expect(error.metadata?.providerCode).toBe("server_is_overloaded");
    // No `retry-after` rides on this frame, and the HTTP response had none either.
    expect(error.metadata?.retryAfter).toBeUndefined();
  });

  it("maps an in-stream rate limit to a 429 RateLimitError", async () => {
    const { thrown } = await failureOf(
      sse({
        type: "error",
        error: {
          message: "Rate limit reached for requests",
          type: "requests",
          code: "rate_limit_exceeded",
          headers: { "retry-after": "7" },
        },
      }),
    );

    expect(thrown).toBeInstanceOf(RateLimitError);
    const error = thrown as LoopZeroAgentError;
    expect(error.metadata?.statusCode).toBe(429);
    expect(error.metadata?.retryAfter).toBe(7);
  });

  it("takes the tool name from the item that ANNOUNCED the call when the done event omits it", async () => {
    // `output_item.added` is the only frame carrying the name in this shape, and the production
    // fallback `c.name.length > 0 ? c.name : item.name` exists precisely for it. Without this case
    // the whole `added` arm can be emptied and every other test stays green — measured.
    const { finish } = await drain(
      sse(
        {
          type: "response.output_item.added",
          item: {
            type: "function_call",
            id: "fc_9",
            call_id: "call_9",
            name: "get_weather",
            arguments: '{"city":"Rio"}',
          },
        },
        {
          type: "response.output_item.done",
          item: { type: "function_call", id: "fc_9", call_id: "call_9" },
        },
        { type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } },
      ),
    );
    expect(finish.toolCalls[0]?.name).toBe("get_weather");
    expect(finish.toolCalls[0]?.id).toBe("call_9");
    expect(finish.toolCalls[0]?.input).toEqual({ city: "Rio" });
  });

  it("stops at [DONE] and ignores anything the provider sends after it", async () => {
    // A stream that keeps being read past its terminator is a stream whose result depends on bytes
    // the protocol says are not part of the response.
    const body =
      'data: {"type":"response.output_text.delta","delta":"kept"}\n\n' +
      "data: [DONE]\n\n" +
      'data: {"type":"response.output_text.delta","delta":" IGNORED"}\n\n' +
      'data: {"type":"response.incomplete","response":{"usage":{"input_tokens":9,"output_tokens":9}}}\n\n';
    const { finish } = await drain(body);
    expect(finish.text).toBe("kept");
    expect(finish.stopReason).toBe("end_turn");
    expect(finish.outputTokens).toBeUndefined();
  });
});
