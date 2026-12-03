/**
 * `LoopZero.models.list({ provider: "requesty" })` lists Requesty's managed policies.
 *
 * No `REQUESTY_API_KEY` exists on the machine that wrote this, so nothing here reached Requesty:
 * every request goes to a stubbed `fetch`. The shapes come from two sources:
 *
 * - Requesty, https://docs.requesty.ai/api-reference/endpoint/models-managed-list.md (read
 *   2026-12-03): `GET https://router.requesty.ai/v1/models/managed`, no authentication required,
 *   `{ object: "list", data: Model[] }` with per-token USD prices, and `ErrorResponse`
 *   `{ error: { origin, message } }` for a 500. `DOCUMENTED_RESPONSE` below is that page's
 *   `Response 200` example, verbatim.
 * - OpenClaw `extensions/requesty/provider-models.ts` and `provider-models.test.ts`: which rows are
 *   skipped (non-chat, malformed, blank id, duplicates) and which values are malformed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuthenticationError, NetworkError, UnknownAgentError } from "../../src/errors.js";
import { LoopZero } from "../../src/index.js";

const MANAGED_URL = "https://router.requesty.ai/v1/models/managed";

const DOCUMENTED_RESPONSE = {
  object: "list",
  data: [
    {
      api: "chat",
      id: "claude-sonnet-4-5",
      object: "model",
      created: 1770317868,
      owned_by: "system",
      input_price: 0.0000033,
      caching_price: 0.00000413,
      cached_price: 0.00000033,
      output_price: 0.0000165,
      pricing: [
        {
          prompt_tokens_threshold: 0,
          input_price: 0.0000033,
          caching_price: 0.00000413,
          caching_5m_price: 0.00000413,
          caching_1h_price: 0.0000066,
          cached_price: 0.00000033,
          output_price: 0.0000165,
        },
      ],
      max_output_tokens: 64000,
      context_window: 1000000,
      supports_caching: true,
      supports_vision: true,
      supports_vision_inline: true,
      supports_vision_url: true,
      supports_computer_use: true,
      supports_reasoning: true,
      supports_image_generation: false,
      supports_tool_calling: true,
      supports_role_developer: false,
      supports_web_search: true,
      supports_output_json_object: true,
      supports_output_json_schema: true,
      description: "Claude Sonnet 4.5 is Anthropic's balanced model for coding and agentic tasks.",
      data_retention: false,
      data_retention_days: 0,
      data_used_for_training: false,
      privacy_comments: "N/A",
      geolocation: "us",
    },
    {
      api: "chat",
      id: "gpt-5-mini@eu",
      object: "model",
      created: 1783669626,
      owned_by: "system",
      input_price: 0.00000025,
      cached_price: 0.000000025,
      output_price: 0.000002,
      max_output_tokens: 128000,
      context_window: 400000,
      supports_caching: true,
      supports_vision: true,
      supports_vision_inline: true,
      supports_vision_url: true,
      supports_reasoning: true,
      supports_tool_calling: true,
      supports_output_json_object: true,
      supports_output_json_schema: true,
      description: "GPT-5 mini is a cost-efficient model for well-defined tasks.",
      data_retention: false,
      data_retention_days: 0,
      data_used_for_training: false,
      privacy_comments: "N/A",
      geolocation: "eu",
    },
  ],
};

interface Captured {
  url: string;
  headers: Record<string, string>;
}

let captured: Captured[] = [];
const savedKey = process.env.REQUESTY_API_KEY;

function respondWith(response: () => Response): void {
  vi.stubGlobal("fetch", (async (input: unknown, init?: { headers?: Record<string, string> }) => {
    captured.push({
      url: String(input),
      headers: Object.fromEntries(
        Object.entries(init?.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
      ),
    });
    return response();
  }) as unknown as typeof fetch);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...DOCUMENTED_RESPONSE.data[0], ...overrides };
}

async function listError(): Promise<unknown> {
  try {
    await LoopZero.models.list({ provider: "requesty" });
  } catch (err) {
    return err;
  }
  throw new Error("listing Requesty models did not throw");
}

beforeEach(() => {
  captured = [];
  delete process.env.REQUESTY_API_KEY;
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (savedKey === undefined) delete process.env.REQUESTY_API_KEY;
  else process.env.REQUESTY_API_KEY = savedKey;
});

describe("LoopZero.models.list for requesty", () => {
  it("asks Requesty for its managed policies at /v1/models/managed", async () => {
    respondWith(() => json(DOCUMENTED_RESPONSE));

    await LoopZero.models.list({ provider: "requesty" });

    expect(captured.map((request) => request.url)).toEqual([MANAGED_URL]);
  });

  it("projects the documented rows with per-million prices, limits and capability flags", async () => {
    respondWith(() => json(DOCUMENTED_RESPONSE));

    const models = await LoopZero.models.list({ provider: "requesty" });

    expect(models[0]).toEqual({
      id: "claude-sonnet-4-5",
      name: "claude-sonnet-4-5",
      displayName: "claude-sonnet-4-5",
      description: "Claude Sonnet 4.5 is Anthropic's balanced model for coding and agentic tasks.",
      contextWindow: 1_000_000,
      maxOutputTokens: 64_000,
      costPerMillionTokens: { input: 3.3, output: 16.5, cacheRead: 0.33, cacheWrite: 4.13 },
      supportsReasoning: true,
      supportsVision: true,
      supportsToolCalling: true,
    });
  });

  it("keeps an EU-only policy, whose id Requesty documents as usable as the model", async () => {
    respondWith(() => json(DOCUMENTED_RESPONSE));

    const models = await LoopZero.models.list({ provider: "requesty" });

    expect(models.map((model) => model.id)).toEqual(["claude-sonnet-4-5", "gpt-5-mini@eu"]);
  });

  it("leaves a price the row does not give absent rather than zero", async () => {
    respondWith(() => json(DOCUMENTED_RESPONSE));

    const models = await LoopZero.models.list({ provider: "requesty" });

    expect(models[1]?.costPerMillionTokens).toEqual({ input: 0.25, output: 2, cacheRead: 0.025 });
  });

  it("skips non-chat, malformed, blank and duplicate rows without dropping later rows", async () => {
    respondWith(() =>
      json({
        object: "list",
        data: [
          null,
          "not-a-row",
          { api: "chat", input_price: 1 },
          row({ id: "text-embedding-3-large", api: "embeddings" }),
          row({ id: "  " }),
          row({ id: "claude-sonnet-4-5" }),
          row({ id: "claude-sonnet-4-5", output_price: 0.000099 }),
          row({ id: "gemini-2.5-pro" }),
        ],
      }),
    );

    const models = await LoopZero.models.list({ provider: "requesty" });

    expect(models.map((model) => model.id)).toEqual(["claude-sonnet-4-5", "gemini-2.5-pro"]);
    expect(models[0]?.costPerMillionTokens?.output).toBe(16.5);
  });

  it("drops malformed limits and prices instead of inventing a value", async () => {
    respondWith(() =>
      json({
        object: "list",
        data: [
          row({
            context_window: -1,
            max_output_tokens: 64_000.5,
            input_price: "1e400",
            output_price: "abc",
            cached_price: -0.1,
            caching_price: Number.POSITIVE_INFINITY,
          }),
        ],
      }),
    );

    const [model] = await LoopZero.models.list({ provider: "requesty" });

    expect(model).not.toHaveProperty("contextWindow");
    expect(model).not.toHaveProperty("maxOutputTokens");
    expect(model).not.toHaveProperty("costPerMillionTokens");
  });

  it("sends no credential when REQUESTY_API_KEY is unset, since the endpoint needs none", async () => {
    respondWith(() => json(DOCUMENTED_RESPONSE));

    await LoopZero.models.list({ provider: "requesty" });

    expect(captured[0]?.headers).not.toHaveProperty("authorization");
  });

  it("sends REQUESTY_API_KEY as a bearer when it is set", async () => {
    process.env.REQUESTY_API_KEY = "rqsty-example-not-real";
    respondWith(() => json(DOCUMENTED_RESPONSE));

    await LoopZero.models.list({ provider: "requesty" });

    expect(captured[0]?.headers.authorization).toBe("Bearer rqsty-example-not-real");
  });

  it("fails with a retryable NetworkError on the documented 500 body", async () => {
    respondWith(() => json({ error: { origin: "router", message: "Internal error" } }, 500));

    const err = await listError();

    expect(err).toBeInstanceOf(NetworkError);
    expect((err as NetworkError).code).toBe("requesty_server_error");
    expect((err as NetworkError).message).toContain("Internal error");
  });

  it("fails with an AuthenticationError when Requesty rejects the key", async () => {
    process.env.REQUESTY_API_KEY = "rqsty-example-not-real";
    respondWith(() => json({ error: { origin: "router", message: "Unauthorized" } }, 401));

    const err = await listError();

    expect(err).toBeInstanceOf(AuthenticationError);
    expect((err as AuthenticationError).code).toBe("requesty_auth_failed");
  });

  it("fails with requesty_models_invalid_response when the body has no data array", async () => {
    respondWith(() => json({ models: [] }));

    const err = await listError();

    expect(err).toBeInstanceOf(UnknownAgentError);
    expect((err as UnknownAgentError).code).toBe("requesty_models_invalid_response");
    expect((err as UnknownAgentError).message).toContain(MANAGED_URL);
  });

  it("fails with requesty_models_invalid_response when the body is not JSON", async () => {
    respondWith(() => new Response("<html>gateway</html>", { status: 200 }));

    const err = await listError();

    expect(err).toBeInstanceOf(UnknownAgentError);
    expect((err as UnknownAgentError).code).toBe("requesty_models_invalid_response");
  });

  it("fails with a NetworkError naming the endpoint when the request does not reach Requesty", async () => {
    vi.stubGlobal("fetch", (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof fetch);

    const err = await listError();

    expect(err).toBeInstanceOf(NetworkError);
    expect((err as NetworkError).message).toContain("/v1/models/managed");
  });
});
