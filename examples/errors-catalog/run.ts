/**
 * Errors — every SDK error extends LoopZeroAgentError, so you catch once and branch on `code`,
 * `isRetryable`, and `instanceof`. Deterministic: constructs typed errors and inspects them (no LLM).
 */
import assert from "node:assert/strict";
import {
  LoopZeroAgentError,
  AuthenticationError,
  RateLimitError,
  NetworkError,
  ConfigurationError,
  isTransientError,
} from "@getloopscale/loopzero-sdk";

const errors: LoopZeroAgentError[] = [
  new AuthenticationError("invalid API key"),
  new RateLimitError("429 — slow down"),
  new NetworkError("connection reset", { code: "network_error" }),
  new ConfigurationError("missing model id"),
];

for (const err of errors) {
  console.log(
    `${err.name.padEnd(20)} base=${err instanceof LoopZeroAgentError} ` +
      `retryable=${err.isRetryable} transient=${isTransientError(err)}`,
  );
}

// --- validate output (assert) ---
assert.ok(errors.every((e) => e instanceof LoopZeroAgentError));
assert.equal(new RateLimitError("x").isRetryable, true);
assert.equal(new AuthenticationError("x").isRetryable, false);
