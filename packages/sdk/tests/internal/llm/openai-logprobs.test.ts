/**
 * Token log probabilities on the chat-completions client: requested with `LlmRequest.logprobs`,
 * collected from the streamed chunks into `LlmFinish.tokenLogprobs`, and absent when the provider
 * sends none. The chunks are OpenRouter's own, recorded on 2026-12-01 (see
 * `tests/fixtures/openrouter-logprobs-recordings-2026-12-01/`): `openai/gpt-4o-mini` streams
 * `choices[].logprobs.content`, `google/gemini-2.5-flash-lite` sends no logprobs at all.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  __testing__buildOpenAIBody,
  __testing__OpenAIStreamAccumulator,
} from "../../../src/internal/llm/openai.js";
import type { LlmFinish, LlmRequest } from "../../../src/internal/llm/types.js";

const DIR = join(import.meta.dirname, "../../fixtures/openrouter-logprobs-recordings-2026-12-01");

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
  model: "openai/gpt-4o-mini",
  messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }],
};

describe("chat-completions log probabilities", () => {
  it("asks_for_logprobs_and_top_logprobs_when_the_request_sets_them", () => {
    const body = __testing__buildOpenAIBody(
      { ...request, logprobs: { topLogprobs: 7 } },
      "openrouter",
    );

    expect(body).toMatchObject({ logprobs: true, top_logprobs: 7 });
  });

  it("leaves_logprobs_out_of_a_request_that_did_not_ask", () => {
    const body = __testing__buildOpenAIBody(request, "openrouter");

    expect("logprobs" in body).toBe(false);
    expect("top_logprobs" in body).toBe(false);
  });

  it("collects_the_recorded_token_logprobs_with_their_alternatives", () => {
    const finish = recordedFinish("openai-gpt-4o-mini-stream-chunks.json");

    expect(finish.text).toBe("A");
    expect(finish.tokenLogprobs).toHaveLength(1);
    const [first] = finish.tokenLogprobs ?? [];
    expect(first?.token).toBe("A");
    expect(first?.topLogprobs.map((alt) => alt.token)).toEqual(expect.arrayContaining(["A", "B"]));
    expect(first?.topLogprobs.every((alt) => Number.isFinite(alt.logprob))).toBe(true);
  });

  it("returns_no_token_logprobs_when_the_recorded_provider_sent_none", () => {
    const finish = recordedFinish("google-gemini-2.5-flash-lite-stream-chunks.json");

    expect(finish.text.length).toBeGreaterThan(0);
    expect(finish.tokenLogprobs).toBeUndefined();
  });

  it("drops_an_entry_whose_logprob_is_not_a_finite_number", () => {
    const accumulator = new __testing__OpenAIStreamAccumulator();

    accumulator.consume({
      choices: [
        {
          index: 0,
          delta: { content: "A" },
          logprobs: {
            content: [
              { token: "A", logprob: "-0.1", top_logprobs: [] },
              { token: "B", logprob: -1, top_logprobs: [{ token: "C", logprob: null }] },
            ],
          },
        },
      ],
    });

    expect(accumulator.finish().tokenLogprobs).toEqual([
      { token: "B", logprob: -1, topLogprobs: [] },
    ]);
  });
});
