/**
 * `evaluateNativeDecisions` against each provider's hosted `/systemone` endpoint.
 *
 * Each provider's block is skipped unless `LOOPZERO_LIVE_<PROVIDER>=1` and its key are set
 * (`LOOPZERO_LIVE_CELERIS` and `CELERIS_API_KEY`, and likewise for FASTINO, LEVANTO, NACE and SUBQ).
 * Each run is billed by the provider. On 2026-12-07, with new accounts' free credit, Celeris,
 * Levanto, Nace and SubQ passed; Fastino asks for paid credit before it issues a key, so it has not
 * run. SubQ passed again the same day with its score `legend` checked against the levels sent.
 *
 *   LOOPZERO_LIVE_SUBQ=1 SUBQ_API_KEY=... \
 *     pnpm --filter=loopzero-sdk exec vitest run tests/integration/live/native-decision-live.test.ts
 */

import { describe, expect, it } from "vitest";

import { evaluateNativeDecisions, type NativeDecisionProvider } from "../../../src/decision.js";

// Celeris's documented ticket, https://docs.celeris.ai/decisions.md ("Question types").
const TICKET = {
  subject: "Charged twice",
  body: "I was charged twice this month and nobody has answered my emails for a week. Please refund one of the payments.",
};

const PROVIDERS: readonly NativeDecisionProvider[] = [
  "celeris",
  "fastino",
  "levanto",
  "nace",
  "subq",
];

for (const provider of PROVIDERS) {
  const upper = provider.toUpperCase();
  const enabled =
    process.env[`LOOPZERO_LIVE_${upper}`] === "1" && process.env[`${upper}_API_KEY`] !== undefined;

  describe.skipIf(!enabled)(`live: ${provider} decisions`, () => {
    it("answers a boolean, a choice and a score about one ticket in one request", async () => {
      const outcomes = await evaluateNativeDecisions(
        [
          { kind: "boolean", question: "The customer is asking for a refund.", context: TICKET },
          {
            kind: "choice",
            question: "Which team should handle this ticket?",
            context: TICKET,
            options: {
              billing: "Payments, invoices and refunds.",
              technical: "Bugs and outages.",
              sales: "Upgrades and quotes.",
            },
          },
          {
            kind: "score",
            question: "How frustrated is the customer, from 0 (calm) to 2 (angry)?",
            context: TICKET,
            min: 0,
            max: 2,
            integer: true,
          },
        ],
        { provider },
      );

      expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true, true]);
      const [refund, team] = outcomes;
      expect(refund?.ok && refund.result.value).toBe(true);
      expect(team?.ok && team.result.value).toBe("billing");
    });
  });
}
