/**
 * Token log probabilities on the OpenAI-compatible chat-completions wire: the request fields that
 * ask for them (`logprobs: true` + `top_logprobs`) and the reader that turns each streamed chunk's
 * `choices[].logprobs.content` into {@link LlmTokenLogprob}s. Used by `openai.ts`.
 *
 * Internal module, not part of the public API.
 */

import type { LlmRequest, LlmTokenLogprob } from "./types.js";

/**
 * A chunk's `choices[].logprobs`, sent only when the request set `logprobs: true` (OpenRouter
 * streams them per chunk, observed 2026-12-01). `content` is `null` when the upstream provider has
 * none. Every member is `unknown` because the wire is not trusted.
 */
export interface OpenAIChunkLogprobs {
  content?: Array<{
    token?: unknown;
    logprob?: unknown;
    top_logprobs?: Array<{ token?: unknown; logprob?: unknown }>;
  }> | null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * The well-formed token entries of one chunk, in order. A value that is not a finite number is not
 * a probability: its entry (or alternative) is dropped, never guessed.
 */
export function readTokenLogprobs(content: OpenAIChunkLogprobs["content"]): LlmTokenLogprob[] {
  const out: LlmTokenLogprob[] = [];
  for (const entry of content ?? []) {
    if (typeof entry.token !== "string" || !isFiniteNumber(entry.logprob)) continue;
    const topLogprobs = (entry.top_logprobs ?? []).flatMap((alt) =>
      typeof alt.token === "string" && isFiniteNumber(alt.logprob)
        ? [{ token: alt.token, logprob: alt.logprob }]
        : [],
    );
    out.push({ token: entry.token, logprob: entry.logprob, topLogprobs });
  }
  return out;
}

/** Ask for token log probabilities: `logprobs: true` plus the alternatives per token. */
export function applyLogprobsRequest(
  body: Record<string, unknown>,
  logprobs: LlmRequest["logprobs"],
): void {
  if (logprobs === undefined) return;
  body.logprobs = true;
  body.top_logprobs = logprobs.topLogprobs;
}
