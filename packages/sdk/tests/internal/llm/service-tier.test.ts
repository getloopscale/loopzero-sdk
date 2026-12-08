/**
 * `LlmRequest.serviceTier` on every provider client: how each one puts the tier on the wire, which
 * ones refuse it, and how the tier the provider reports comes back on `LlmFinish.servedServiceTier`.
 *
 * The wire names come from each provider's own documentation, read on 2026-12-01:
 * - OpenAI: `service_tier` ("default", "flex", "priority"), echoed on the response
 *   (https://developers.openai.com/api/docs/guides/priority-processing).
 * - OpenRouter: `service_tier` passed through, echoed on the response, "fast" spelled as "priority"
 *   (https://openrouter.ai/docs/guides/features/service-tiers).
 * - Google Gemini OpenAI-compatible endpoint: `service_tier` "flex" or "priority", standard when
 *   unset (https://aistudio.google.com/docs/openai), tier served in `x-gemini-service-tier`
 *   (https://aistudio.google.com/docs/priority-inference).
 * - Anthropic: `speed: "fast"` runs the same model on faster inference and `usage.speed` reports
 *   it (https://platform.claude.com/docs/en/build-with-claude/fast-mode); there is no flex tier.
 *
 * The OpenRouter chunks are OpenRouter's own, recorded on 2026-12-01 against `openai/gpt-6-luna`
 * (served by OpenAI) with and without `service_tier: "priority"` (see
 * `tests/fixtures/openrouter-service-tier-recordings-2026-12-01/`).
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { ConfigurationError } from "../../../src/errors.js";
import { AnthropicClient } from "../../../src/internal/llm/anthropic.js";
import { BedrockAnthropicClient } from "../../../src/internal/llm/bedrock-anthropic.js";
import { OllamaNativeClient } from "../../../src/internal/llm/ollama-native.js";
import {
  __testing__buildOpenAIBody,
  __testing__OpenAIStreamAccumulator,
  OpenAIClient,
} from "../../../src/internal/llm/openai.js";
import { ResponsesApiClient } from "../../../src/internal/llm/responses.js";
import type { LlmClient, LlmFinish, LlmRequest } from "../../../src/internal/llm/types.js";
import { VertexRouterClient } from "../../../src/internal/llm/vertex-router.js";

const DIR = join(
  import.meta.dirname,
  "../../fixtures/openrouter-service-tier-recordings-2026-12-01",
);

type RecordedChunk = Parameters<
  InstanceType<typeof __testing__OpenAIStreamAccumulator>["consume"]
>[0];

function recordedFinish(file: string): LlmFinish {
  const chunks = JSON.parse(readFileSync(join(DIR, file), "utf8")) as RecordedChunk[];
  const accumulator = new __testing__OpenAIStreamAccumulator();
  for (const chunk of chunks) accumulator.consume(chunk);
  return accumulator.finish();
}

const request: LlmRequest = {
  model: "openai/gpt-6-luna",
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
};

async function drain(client: LlmClient, req: LlmRequest): Promise<LlmFinish> {
  const generator = client.stream(req, new AbortController().signal);
  while (true) {
    const next = await generator.next();
    if (next.done === true) return next.value;
  }
}

async function caughtFrom(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  return undefined;
}

function sseResponse(frames: string[], headers: Record<string, string> = {}): Response {
  return new Response(frames.join(""), {
    status: 200,
    headers: { "content-type": "text/event-stream", ...headers },
  });
}

/** A fetch that fails the test if any request reaches it. */
const unreachableFetch: typeof fetch = async () => {
  throw new Error("the request reached the network although the tier should have been refused");
};

function expectRefusal(caught: unknown, provider: string, tier: string): void {
  expect(caught).toBeInstanceOf(ConfigurationError);
  expect((caught as ConfigurationError).code).toBe("service_tier_unsupported");
  expect((caught as Error).message).toContain(`"${provider}"`);
  expect((caught as Error).message).toContain(`"${tier}"`);
}

describe("chat-completions service tier on the wire", () => {
  it("sends_service_tier_priority_to_openai", () => {
    const body = __testing__buildOpenAIBody({ ...request, serviceTier: "priority" }, "openai");

    expect(body.service_tier).toBe("priority");
  });

  it("passes_every_tier_through_to_openrouter", () => {
    for (const tier of ["default", "flex", "priority"] as const) {
      const body = __testing__buildOpenAIBody({ ...request, serviceTier: tier }, "openrouter");
      expect(body.service_tier).toBe(tier);
    }
  });

  it("sends_flex_and_priority_to_google_and_leaves_default_unset", () => {
    expect(
      __testing__buildOpenAIBody({ ...request, serviceTier: "priority" }, "google").service_tier,
    ).toBe("priority");
    expect(
      __testing__buildOpenAIBody({ ...request, serviceTier: "flex" }, "google").service_tier,
    ).toBe("flex");
    expect(
      "service_tier" in
        __testing__buildOpenAIBody({ ...request, serviceTier: "default" }, "google"),
    ).toBe(false);
  });

  it("leaves_service_tier_out_of_a_request_that_did_not_ask", () => {
    expect("service_tier" in __testing__buildOpenAIBody(request, "openai")).toBe(false);
    expect("service_tier" in __testing__buildOpenAIBody(request, "openrouter")).toBe(false);
  });

  it("refuses_priority_on_a_chat_completions_provider_with_no_documented_tier", async () => {
    const client = new OpenAIClient({ apiKey: "k", providerName: "groq", fetch: unreachableFetch });

    const caught = await caughtFrom(() => drain(client, { ...request, serviceTier: "priority" }));

    expectRefusal(caught, "groq", "priority");
  });

  it("sends_nothing_for_default_on_a_provider_with_no_tier", () => {
    const body = __testing__buildOpenAIBody({ ...request, serviceTier: "default" }, "xai");

    expect("service_tier" in body).toBe(false);
  });
});

describe("chat-completions served service tier", () => {
  it("reports_priority_from_the_recorded_openrouter_priority_stream", () => {
    const finish = recordedFinish("openai-gpt-6-luna-priority-stream-chunks.json");

    expect(finish.text).toBe("A");
    expect(finish.servedServiceTier).toBe("priority");
  });

  it("reports_default_from_the_recorded_openrouter_stream_without_a_tier", () => {
    const finish = recordedFinish("openai-gpt-6-luna-default-stream-chunks.json");

    expect(finish.servedServiceTier).toBe("default");
  });

  it("reports_nothing_when_the_stream_names_no_tier", () => {
    const accumulator = new __testing__OpenAIStreamAccumulator();
    accumulator.consume({
      choices: [{ index: 0, delta: { content: "A" }, finish_reason: "stop" }],
    });

    expect(accumulator.finish().servedServiceTier).toBeUndefined();
  });

  it("reads_the_gemini_tier_header_when_google_sends_no_body_field", async () => {
    const frames = [
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "A" }, finish_reason: "stop" }] })}\n\n`,
      "data: [DONE]\n\n",
    ];
    const client = new OpenAIClient({
      apiKey: "k",
      providerName: "google",
      fetch: async () => sseResponse(frames, { "x-gemini-service-tier": "standard" }),
    });

    const finish = await drain(client, { ...request, serviceTier: "priority" });

    expect(finish.servedServiceTier).toBe("default");
  });
});

describe("anthropic service tier", () => {
  function anthropicFrames(usage: Record<string, unknown>): string[] {
    const frame = (event: string, data: Record<string, unknown>): string =>
      `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;
    return [
      frame("message_start", { message: { usage: { input_tokens: 5, ...usage } } }),
      frame("content_block_delta", { index: 0, delta: { type: "text_delta", text: "A" } }),
      frame("message_delta", { delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } }),
      frame("message_stop", {}),
    ];
  }

  function recordingClient(
    bodies: Record<string, unknown>[],
    usage: Record<string, unknown>,
    providerName?: string,
  ): AnthropicClient {
    return new AnthropicClient({
      apiKey: "k",
      ...(providerName !== undefined ? { providerName } : {}),
      fetch: async (_input, init) => {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return sseResponse(anthropicFrames(usage));
      },
    });
  }

  it("asks_for_fast_mode_when_the_tier_is_priority_and_reports_it_back", async () => {
    const bodies: Record<string, unknown>[] = [];
    const client = recordingClient(bodies, { speed: "fast" });

    const finish = await drain(client, {
      ...request,
      model: "claude-opus-5-5",
      serviceTier: "priority",
    });

    expect(bodies[0]?.speed).toBe("fast");
    expect(finish.servedServiceTier).toBe("priority");
  });

  it("sends_no_speed_for_default_and_reports_standard_as_default", async () => {
    const bodies: Record<string, unknown>[] = [];
    const client = recordingClient(bodies, { speed: "standard" });

    const finish = await drain(client, {
      ...request,
      model: "claude-opus-5-5",
      serviceTier: "default",
    });

    expect("speed" in (bodies[0] ?? {})).toBe(false);
    expect(finish.servedServiceTier).toBe("default");
  });

  it("refuses_flex_because_anthropic_has_no_flex_tier", async () => {
    const client = new AnthropicClient({ apiKey: "k", fetch: unreachableFetch });

    const caught = await caughtFrom(() =>
      drain(client, { ...request, model: "claude-opus-5-5", serviceTier: "flex" }),
    );

    expectRefusal(caught, "anthropic", "flex");
  });

  it("refuses_priority_on_another_provider_that_speaks_the_anthropic_wire", async () => {
    const client = new AnthropicClient({
      apiKey: "k",
      providerName: "minimax",
      fetch: unreachableFetch,
    });

    const caught = await caughtFrom(() => drain(client, { ...request, serviceTier: "priority" }));

    expectRefusal(caught, "minimax", "priority");
  });
});

describe("clients with no service tier refuse one before any request", () => {
  const tiered: LlmRequest = { ...request, serviceTier: "priority" };

  it("refuses_on_bedrock", async () => {
    const client = new BedrockAnthropicClient({ apiKey: "k", fetch: unreachableFetch });
    expectRefusal(await caughtFrom(() => drain(client, tiered)), "bedrock", "priority");
  });

  it("refuses_on_vertex", async () => {
    const client = new VertexRouterClient({ apiKey: "k", fetch: unreachableFetch });
    expectRefusal(await caughtFrom(() => drain(client, tiered)), "vertex", "priority");
  });

  it("refuses_on_the_responses_transport", async () => {
    const client = new ResponsesApiClient({
      apiKey: "k",
      providerName: "openai-chatgpt",
      fetch: unreachableFetch,
    });
    expectRefusal(await caughtFrom(() => drain(client, tiered)), "openai-chatgpt", "priority");
  });

  it("refuses_on_native_ollama", async () => {
    const client = new OllamaNativeClient({ fetch: unreachableFetch });
    expectRefusal(await caughtFrom(() => drain(client, tiered)), "ollama", "priority");
  });
});
