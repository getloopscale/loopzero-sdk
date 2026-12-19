/**
 * getloopscale/loopzero-sdk#180 and #181 — the reasoning fields of a Responses request.
 *
 * #180: the ChatGPT backend refuses an effort its model does not offer (`minimal` on
 * `gpt-5.6-luna`), and the refusal lists the efforts it does offer. The transport retries once with
 * the nearest one and keeps that choice for the rest of the client's life.
 *
 * #181: reasoning summaries stream only when the request asks for them, so a profile that declares
 * `reasoningSummaries` sends `reasoning.summary: "auto"` with the effort.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildResponsesBody, ResponsesApiClient } from "../../../src/internal/llm/responses.js";
import { nearestEffort, offeredEfforts } from "../../../src/internal/llm/responses-effort.js";
import { resolveProviderChain } from "../../../src/internal/llm/router.js";
import type { LlmEvent, LlmFinish, LlmRequest } from "../../../src/internal/llm/types.js";
import { _resetBuiltinsRegistered } from "../../../src/internal/providers/builtin/index.js";
import {
  _resetProvidersForTests,
  registerProvider,
} from "../../../src/internal/providers/registry.js";

/** The error body the ChatGPT backend returned for `minimal` on `gpt-5.6-luna`, recorded 2026-12-19. */
const MINIMAL_REFUSED = {
  error: {
    message:
      "Unsupported value: 'minimal' is not supported with the 'gpt-5.6-luna' model. Supported values are: 'none', 'low', 'medium', 'high', 'xhigh', and 'max'.",
    type: "invalid_request_error",
    param: "reasoning.effort",
    code: "unsupported_value",
  },
};

const ANSWER = `${[
  { type: "response.output_text.delta", delta: "351" },
  { type: "response.completed", response: { usage: { input_tokens: 3, output_tokens: 1 } } },
]
  .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n`)
  .join("\n")}\n`;

function request(effort: string): LlmRequest {
  return {
    model: "gpt-5.6-luna",
    messages: [{ role: "user", content: [{ type: "text", text: "27 times 13?" }] }],
    reasoning: { effort },
  } as LlmRequest;
}

/** Replies with each `{ status, body }` in turn and records every request body it was sent. */
function scriptedFetch(replies: ReadonlyArray<{ status: number; body: string }>) {
  const sent: Array<Record<string, unknown>> = [];
  const impl = (async (_url: unknown, init?: { body?: string }) => {
    sent.push(JSON.parse(init?.body ?? "{}") as Record<string, unknown>);
    const reply = replies[Math.min(sent.length - 1, replies.length - 1)];
    if (reply === undefined) throw new Error("no scripted reply");
    return new Response(reply.body, {
      status: reply.status,
      headers: {
        "content-type": reply.status === 200 ? "text/event-stream" : "application/json",
      },
    });
  }) as typeof fetch;
  return { fetch: impl, sent };
}

async function drain(client: ResponsesApiClient, llmRequest: LlmRequest): Promise<LlmFinish> {
  const gen: AsyncGenerator<LlmEvent, LlmFinish, void> = client.stream(
    llmRequest,
    new AbortController().signal,
  );
  let step = await gen.next();
  while (step.done !== true) step = await gen.next();
  return step.value;
}

const effortOf = (body: Record<string, unknown>): unknown =>
  (body.reasoning as { effort?: unknown } | undefined)?.effort;

describe("an effort the model does not offer", () => {
  it("reads the offered efforts from the refusal", () => {
    expect(offeredEfforts(MINIMAL_REFUSED)).toEqual([
      "none",
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("is not read from an error about another field", () => {
    const other = { error: { ...MINIMAL_REFUSED.error, param: "model" } };
    expect(offeredEfforts(other)).toBeUndefined();
  });

  it("moves to the higher neighbour on a tie", () => {
    expect(nearestEffort("minimal", ["none", "low", "medium", "high", "xhigh", "max"])).toBe("low");
  });

  it("moves to the only neighbour on one side", () => {
    expect(nearestEffort("max", ["low", "medium", "high"])).toBe("high");
  });

  it("does not guess for an effort outside the known scale", () => {
    expect(nearestEffort("turbo", ["low", "high"])).toBeUndefined();
  });

  it("answers after one retry with the nearest offered effort", async () => {
    const wire = scriptedFetch([
      { status: 400, body: JSON.stringify(MINIMAL_REFUSED) },
      { status: 200, body: ANSWER },
    ]);
    const client = new ResponsesApiClient({ apiKey: "k", fetch: wire.fetch });

    const finish = await drain(client, request("minimal"));

    expect(finish.text).toBe("351");
    expect(wire.sent.map(effortOf)).toEqual(["minimal", "low"]);
  });

  it("sends the substituted effort first on the next round", async () => {
    const wire = scriptedFetch([
      { status: 400, body: JSON.stringify(MINIMAL_REFUSED) },
      { status: 200, body: ANSWER },
    ]);
    const client = new ResponsesApiClient({ apiKey: "k", fetch: wire.fetch });
    await drain(client, request("minimal"));

    await drain(client, request("minimal"));

    expect(wire.sent.map(effortOf)).toEqual(["minimal", "low", "low"]);
  });

  it("still fails when the retry is refused too", async () => {
    const wire = scriptedFetch([{ status: 400, body: JSON.stringify(MINIMAL_REFUSED) }]);
    const client = new ResponsesApiClient({ apiKey: "k", fetch: wire.fetch });

    await expect(drain(client, request("minimal"))).rejects.toThrow(
      /is not supported with the 'gpt-5\.6-luna' model/,
    );
    expect(wire.sent).toHaveLength(2);
  });
});

describe("reasoning summaries", () => {
  it("are asked for when the profile declares them", () => {
    const body = buildResponsesBody(request("high"), { reasoningSummaries: true });
    expect(body.reasoning).toEqual({ effort: "high", summary: "auto" });
  });

  it("are not asked for by a profile that does not declare them", () => {
    const body = buildResponsesBody(request("high"), {});
    expect(body.reasoning).toEqual({ effort: "high" });
  });

  it("are not asked for without an effort", () => {
    const { reasoning: _effort, ...noReasoning } = request("high");
    const body = buildResponsesBody(noReasoning as LlmRequest, { reasoningSummaries: true });
    expect(body.reasoning).toBeUndefined();
  });

  describe("through the router", () => {
    beforeEach(() => {
      _resetProvidersForTests();
      _resetBuiltinsRegistered();
    });
    afterEach(() => {
      _resetProvidersForTests();
      _resetBuiltinsRegistered();
    });

    it("reach the wire for a responses profile that declares them", async () => {
      const wire = scriptedFetch([{ status: 200, body: ANSWER }]);
      registerProvider({
        name: "summaries-test",
        apiMode: "responses_api",
        authType: "api_key",
        baseUrl: "http://127.0.0.1:9/v1",
        envVars: [],
        fallbackModels: [],
        reasoningSummaries: true,
        transform: { fetch: () => wire.fetch },
      });
      const [client] = resolveProviderChain({
        primary: "summaries-test",
        apiKeys: { "summaries-test": ["k"] },
      });
      if (client === undefined) throw new Error("no client resolved");

      const gen = client.stream(request("high"), new AbortController().signal);
      let step = await gen.next();
      while (step.done !== true) step = await gen.next();

      expect(wire.sent[0]?.reasoning).toEqual({ effort: "high", summary: "auto" });
    });
  });
});
