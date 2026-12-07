/**
 * `evaluateLiquidDecisions` against Liquid AI's hosted `/systemone` endpoint.
 *
 * Skipped unless `LOOPZERO_LIVE_LIQUID=1` and `LIQUID_API_KEY` are set. The model is
 * `LOOPZERO_LIQUID_MODEL`, `d1.2` by default. Each run is billed by Liquid on input tokens. First
 * run on 2026-12-07, with a new account's free credit: passed on `d1.2` and on `d1.3-ultra`.
 *
 *   LOOPZERO_LIVE_LIQUID=1 LIQUID_API_KEY=liquid_... \
 *     pnpm --filter=loopzero-sdk exec vitest run tests/integration/live/liquid-decision-live.test.ts
 */

import { describe, expect, it } from "vitest";

import { evaluateLiquidDecisions } from "../../../src/index.js";

const enabled =
  process.env.LOOPZERO_LIVE_LIQUID === "1" && process.env.LIQUID_API_KEY !== undefined;
const model = process.env.LOOPZERO_LIQUID_MODEL ?? "d1.2";

// Liquid's own "Combining Question Types" ticket, https://docs.liquid.ai/lfm/models/d1.md.
const TICKET = {
  message:
    "The checkout page crashes with a white screen whenever I try to apply a promo code. I've tried three different browsers. This is blocking a $4,200 order for our team and we need to place it before our procurement window closes on Friday.",
  account: { plan: "enterprise", arr: 52000, customer_since: "2022-03-15" },
};

describe.skipIf(!enabled)("live: Liquid decisions", () => {
  it("answers the documented ticket's three questions in one request", async () => {
    const outcomes = await evaluateLiquidDecisions(
      [
        { kind: "boolean", question: "Is the customer reporting a software bug?", context: TICKET },
        {
          kind: "choice",
          question: "Which team should handle this ticket?",
          context: TICKET,
          options: {
            billing: "Billing, invoicing, charges, and payment method issues",
            engineering: "Software bugs, crashes, and technical malfunctions",
          },
        },
        {
          kind: "score",
          question: "How urgent is this ticket, from 0 (low) to 2 (high)?",
          context: TICKET,
          min: 0,
          max: 2,
          integer: true,
        },
      ],
      { model },
    );

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true, true]);
    const [isBug, team] = outcomes;
    expect(isBug?.ok && isBug.result.value).toBe(true);
    expect(team?.ok && team.result.value).toBe("engineering");
  });
});
