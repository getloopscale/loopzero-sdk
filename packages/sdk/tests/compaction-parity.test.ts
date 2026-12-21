import { describe, expect, it } from "vitest";

import { type CompressibleMessage, compactTranscript } from "../src/compaction.js";
import { setDiagnosticsSink } from "../src/internal/diagnostics.js";

/**
 * V3-3 parity with loopcode's `tests/unit/compaction.test.ts`. The other parity blocks (split,
 * checkpoint, no-op, template, filter) are the same cases `compaction.test.ts` runs, so only the
 * one it lacks stays here: the fail-safe in token-budget mode must carry the summarizer's own
 * error message to the diagnostics channel.
 */
const MARKER = "<conversation-checkpoint>";
const msg = (role: CompressibleMessage["role"], content: string): CompressibleMessage => ({
  role,
  content,
});
// ~100 tokens each (400 chars), matching loopcode's test sizing.
const big = (id: string): CompressibleMessage => msg("user", `${id}:${"x".repeat(400)}`);

describe("compaction parity with loopcode (V3-3)", () => {
  it("test_compactTranscript_token_budget_parity_failsafe_on_summarizer_error", async () => {
    // loopcode test_compactTranscript_falls_back_on_summarizer_error
    // loopzero#147 — the fail-safe warning now goes through the interceptable diagnostics channel
    // instead of straight to the terminal.
    const emitted: string[] = [];
    setDiagnosticsSink((m) => emitted.push(m));
    const messages = [big("a"), big("b"), big("c"), big("d")];
    const out = await compactTranscript(messages, {
      keepTokens: 250,
      marker: MARKER,
      failSafe: true,
      summarize: async () => {
        throw new Error("summarizer down");
      },
    });
    expect(out).toEqual(messages); // original unchanged
    expect(emitted.join("")).toContain("summarizer down");
    setDiagnosticsSink(undefined);
  });
});
