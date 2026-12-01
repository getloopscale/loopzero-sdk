/**
 * The `huggingface` route reaches Hugging Face's OpenAI-compatible router (getloopscale/loopzero-sdk#3).
 *
 * The catalog pointed the route at `https://api-inference.huggingface.co/v1`, a host that no longer
 * resolves, so every `huggingface/<model>` turn failed with `fetch failed` before reaching Hugging
 * Face. Hugging Face documents `https://router.huggingface.co/v1` as the OpenAI-compatible base URL
 * (https://huggingface.co/docs/inference-providers/index, read on 2026-12-01).
 *
 * The router answers an account without credits with HTTP 402 and a body whose `error` is a plain
 * string, not OpenAI's `{ error: { message } }` object. The recording in
 * `tests/fixtures/huggingface-router-recordings-2026-12-01/` is that answer, captured live on
 * 2026-12-01; the reason it carries is the only thing that tells the consumer what to do.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LoopZeroAgentError } from "../../../src/errors.js";
import { resolveProviderChain } from "../../../src/internal/llm/router.js";
import {
  _resetBuiltinsRegistered,
  registerBuiltins,
} from "../../../src/internal/providers/builtin/index.js";
import { _resetProvidersForTests } from "../../../src/internal/providers/registry.js";
import { captureRequest } from "../../helpers/capture-request.js";

const ROUTER_BASE_URL = "https://router.huggingface.co/v1";
const CATALOG_PATH = join(
  import.meta.dirname,
  "../../../src/internal/providers/provider-catalog.json",
);
const RECORDED_402 = join(
  import.meta.dirname,
  "../../fixtures/huggingface-router-recordings-2026-12-01/chat-completions-402-prepaid-credits.json",
);

interface RecordedExchange {
  recorded: string;
  response: { status: number; headers: Record<string, string>; body: { error: string } };
}

function loadRecorded402(): RecordedExchange {
  return JSON.parse(readFileSync(RECORDED_402, "utf8")) as RecordedExchange;
}

async function failureFor(recorded: RecordedExchange): Promise<unknown> {
  vi.stubGlobal(
    "fetch",
    (async () =>
      new Response(JSON.stringify(recorded.response.body), {
        status: recorded.response.status,
        headers: recorded.response.headers,
      })) as unknown as typeof fetch,
  );
  try {
    const [client] = resolveProviderChain({
      primary: "huggingface",
      apiKeys: { huggingface: ["hf_test_token"] },
    });
    if (client === undefined) throw new Error("no client resolved for huggingface");
    const gen = (
      client as unknown as { stream: (r: unknown, s: AbortSignal) => AsyncGenerator }
    ).stream(
      {
        model: "meta-llama/Llama-3.2-3B-Instruct",
        messages: [{ role: "user", content: [{ type: "text", text: "Reply only: pong" }] }],
      },
      new AbortController().signal,
    );
    try {
      let r = await gen.next();
      while (!r.done) r = await gen.next();
    } catch (err) {
      return err;
    }
    throw new Error("the recorded 402 did not fail the turn");
  } finally {
    vi.unstubAllGlobals();
  }
}

beforeEach(() => {
  _resetProvidersForTests();
  _resetBuiltinsRegistered();
  registerBuiltins();
});

afterEach(() => {
  _resetProvidersForTests();
  _resetBuiltinsRegistered();
});

describe("the huggingface route", () => {
  it("sends_chat_completions_to_the_hugging_face_router", async () => {
    const captured = await captureRequest({
      primary: "huggingface",
      apiKeys: { huggingface: ["hf_test_token"] },
    });

    expect(captured.url).toBe(`${ROUTER_BASE_URL}/chat/completions`);
    expect(captured.authorization).toBe("Bearer hf_test_token");
  });

  it("points_no_catalog_entry_at_the_retired_inference_api_host", () => {
    const catalog = readFileSync(CATALOG_PATH, "utf8");
    const hosts = [...catalog.matchAll(/https?:\/\/([a-z0-9.-]*huggingface\.co)/gi)].map(
      (m) => m[1],
    );

    expect(hosts).not.toHaveLength(0);
    expect(hosts.every((host) => host === "router.huggingface.co")).toBe(true);
  });

  it("surfaces_the_recorded_402_as_a_quota_error_naming_the_provider_and_the_reason", async () => {
    const recorded = loadRecorded402();
    const err = await failureFor(recorded);

    expect(err).toBeInstanceOf(LoopZeroAgentError);
    const typed = err as LoopZeroAgentError;
    expect(typed.code).toBe("huggingface_quota_exceeded");
    expect(typed.metadata?.code).toBe("quota_exceeded");
    expect(typed.metadata?.statusCode).toBe(402);
    expect(typed.isRetryable).toBe(false);
    expect(typed.message).toBe(
      `huggingface API error: quota_exceeded (HTTP 402): ${recorded.response.body.error}`,
    );
  });
});
