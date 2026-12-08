/**
 * `evaluateRerankDecision` against a real reranker server.
 *
 * Skipped unless `LOOPZERO_LIVE_RERANK=1` and `LOOPZERO_RERANK_BASE_URL` are set. The protocol is
 * `LOOPZERO_RERANK_PROTOCOL` (`tei` by default, or `cohere`); `cohere` also needs
 * `LOOPZERO_RERANK_MODEL`, and `LOOPZERO_RERANK_API_KEY` is sent when set. Measured on 2026-12-01
 * with Hugging Face TEI `cpu-1.9.4` and Infinity `0.0.80-cpu`, both serving
 * `BAAI/bge-reranker-base` on 127.0.0.1:
 *
 *   docker run -d --name loopzero-rerank-live -p 127.0.0.1:8080:80 \
 *     ghcr.io/huggingface/text-embeddings-inference:cpu-1.9.4 --model-id BAAI/bge-reranker-base
 *   LOOPZERO_LIVE_RERANK=1 LOOPZERO_RERANK_BASE_URL=http://127.0.0.1:8080 \
 *     pnpm --filter=loopzero-sdk exec vitest run tests/integration/live/rerank-decision-live.test.ts
 */

import { describe, expect, it } from "vitest";

import { evaluateRerankDecision, type RerankProtocol } from "../../../src/decision.js";

const baseUrl = process.env.LOOPZERO_RERANK_BASE_URL;
const protocol = (process.env.LOOPZERO_RERANK_PROTOCOL ?? "tei") as RerankProtocol;
const model = process.env.LOOPZERO_RERANK_MODEL;
const apiKey = process.env.LOOPZERO_RERANK_API_KEY;
const enabled = process.env.LOOPZERO_LIVE_RERANK === "1" && baseUrl !== undefined;

const server = {
  protocol,
  baseUrl: baseUrl ?? "",
  ...(model !== undefined ? { model } : {}),
  ...(apiKey !== undefined ? { apiKey } : {}),
};

describe.skipIf(!enabled)("live: rerank decisions", () => {
  it("routes an outage ticket to the support option", async () => {
    const result = await evaluateRerankDecision(
      {
        kind: "choice",
        question: "Which team owns this ticket?",
        context: "Checkout returns HTTP 500 for every customer since 09:00. Nobody can pay.",
        options: {
          billing: "Invoices, refunds and changes to billing details",
          support: "Outages, errors and bugs that stop customers from using the product",
          sales: "Questions about pricing plans before buying",
        },
      },
      server,
    );

    expect(result.value).toBe("support");
    for (const score of Object.values(result.scores)) {
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(1);
    }
  });

  it("tells a relevant passage from an irrelevant one at threshold 0.5", async () => {
    const ask = (passage: string) =>
      evaluateRerankDecision(
        {
          kind: "boolean",
          question: "Would this passage help answer the message?",
          context: "How do I reset my password?",
          instructions: passage,
        },
        { ...server, booleanThreshold: 0.5 },
      );

    const relevant = await ask(
      "To reset your password, open Settings, then Security, and choose Reset password.",
    );
    const irrelevant = await ask(
      "Our office is closed on public holidays and reopens the next working day.",
    );

    expect([relevant.value, irrelevant.value]).toEqual([true, false]);
  });
});
