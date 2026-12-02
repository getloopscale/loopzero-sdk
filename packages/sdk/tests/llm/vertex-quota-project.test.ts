/**
 * `GOOGLE_CLOUD_QUOTA_PROJECT` bills a Vertex request to another project through the
 * `x-goog-user-project` header.
 *
 * Google's contract: "x-goog-user-project: the project to use for quota and billing", set from the
 * quota project of user credentials (https://cloud.google.com/docs/authentication/troubleshoot-adc#user-creds-client-based,
 * read 2026-12-02). OpenClaw `docs/providers/google-vertex.md` (commit 29dd5746) names the same
 * variable and header. Both Vertex dialects go through here: Gemini over the OpenAI-compatible
 * endpoint and Claude over `:rawPredict`.
 *
 * No live call: there is no Google Cloud project or ADC file on the machine that wrote this.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { LlmClient, LlmRequest } from "../../src/internal/llm/types.js";
import { VertexAnthropicClient } from "../../src/internal/llm/vertex-anthropic.js";
import {
  __resetVertexAuth,
  __setVertexAuthClientForTests,
} from "../../src/internal/llm/vertex-auth.js";
import { VertexGeminiClient } from "../../src/internal/llm/vertex-gemini.js";

const GEMINI_REQ: LlmRequest = {
  model: "vertex/google/gemini-3.5-flash",
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
};
const CLAUDE_REQ: LlmRequest = {
  model: "vertex/anthropic/claude-sonnet-4-5@20250929",
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
};

const originalEnv = { ...process.env };
beforeEach(() => {
  process.env = { ...originalEnv };
  delete process.env.GOOGLE_CLOUD_QUOTA_PROJECT;
  process.env.GOOGLE_CLOUD_PROJECT = "proj-1";
  process.env.GOOGLE_CLOUD_LOCATION = "us-central1";
  __resetVertexAuth();
  __setVertexAuthClientForTests({ getAccessToken: async () => ({ token: "vt-token" }) });
});
afterEach(() => {
  process.env = originalEnv;
  __resetVertexAuth();
});

const GEMINI_SSE =
  'data: {"choices":[{"index":0,"delta":{"content":"hi"}}]}\n\n' +
  'data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n' +
  "data: [DONE]\n\n";
const CLAUDE_JSON = JSON.stringify({ content: [], stop_reason: "end_turn" });

/** A fetch that records the headers of the one request and answers with `body`. */
function recordingFetch(
  seen: Array<Record<string, string>>,
  body: string,
  contentType: string,
): typeof fetch {
  return (async (_url: unknown, init?: RequestInit) => {
    seen.push(
      Object.fromEntries(
        Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
          k.toLowerCase(),
          v,
        ]),
      ),
    );
    return new Response(body, { status: 200, headers: { "content-type": contentType } });
  }) as unknown as typeof fetch;
}

async function runOnce(client: LlmClient, request: LlmRequest): Promise<void> {
  const gen = client.stream(request, new AbortController().signal);
  let r = await gen.next();
  while (!r.done) r = await gen.next();
}

describe("Vertex quota project", () => {
  it("gemini on vertex sends GOOGLE_CLOUD_QUOTA_PROJECT as x-goog-user-project", async () => {
    process.env.GOOGLE_CLOUD_QUOTA_PROJECT = "billing-proj";
    const seen: Array<Record<string, string>> = [];

    await runOnce(
      new VertexGeminiClient({ fetch: recordingFetch(seen, GEMINI_SSE, "text/event-stream") }),
      GEMINI_REQ,
    );

    expect(seen).toHaveLength(1);
    expect(seen[0]?.["x-goog-user-project"]).toBe("billing-proj");
  });

  it("claude on vertex sends GOOGLE_CLOUD_QUOTA_PROJECT as x-goog-user-project", async () => {
    process.env.GOOGLE_CLOUD_QUOTA_PROJECT = "billing-proj";
    const seen: Array<Record<string, string>> = [];

    await runOnce(
      new VertexAnthropicClient({
        fetch: recordingFetch(seen, CLAUDE_JSON, "application/json"),
      }),
      CLAUDE_REQ,
    );

    expect(seen).toHaveLength(1);
    expect(seen[0]?.["x-goog-user-project"]).toBe("billing-proj");
  });

  it("without GOOGLE_CLOUD_QUOTA_PROJECT no x-goog-user-project header is sent", async () => {
    const seen: Array<Record<string, string>> = [];

    await runOnce(
      new VertexGeminiClient({ fetch: recordingFetch(seen, GEMINI_SSE, "text/event-stream") }),
      GEMINI_REQ,
    );

    expect(seen[0]).not.toHaveProperty("x-goog-user-project");
  });
});
