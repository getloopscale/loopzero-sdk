/**
 * The decision providers added beside the System One five, against their hosted APIs.
 *
 * Each provider's block is skipped unless `LOOPZERO_LIVE_<PROVIDER>=1` and one of its key variables
 * are set (`LOOPZERO_LIVE_TYPESAFE` and `TYPESAFE_AI_API_KEY`, `LOOPZERO_LIVE_OPENAI` and
 * `OPENAI_API_KEY`, and so on; Vertex also needs `GOOGLE_VERTEX_PROJECT`). Each run is billed by the
 * provider. On 2026-12-20 TypeSafe (`jev-latest`) passed all three tests, the box included; the
 * other providers have not run, for want of a key.
 *
 *   LOOPZERO_LIVE_TYPESAFE=1 TYPESAFE_AI_API_KEY=... \
 *     pnpm --filter=loopzero-sdk exec vitest run tests/integration/live/decision-providers-live.test.ts
 */

import { deflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import {
  Classifier,
  ClassifierBackend,
  evaluateNativeDecision,
  evaluateNativeDecisions,
  type NativeDecisionProvider,
} from "../../../src/decision.js";
import { NATIVE_PROVIDERS } from "../../../src/internal/decision/native-providers.js";

const TICKET = {
  subject: "Charged twice",
  body: "I was charged twice this month and nobody has answered my emails for a week. Please refund one of the payments.",
};

const PROVIDERS: readonly NativeDecisionProvider[] = [
  "typesafe",
  "baseten",
  "perplexity",
  "heygen",
  "parallel",
  "scaledown",
  "openai",
  "gateway",
  "google",
  "vertex",
];

function enabled(provider: NativeDecisionProvider): boolean {
  const flag = process.env[`LOOPZERO_LIVE_${provider.toUpperCase()}`] === "1";
  const key = NATIVE_PROVIDERS[provider].apiKeyVariables.some((name) => Boolean(process.env[name]));
  return flag && key;
}

/**
 * A 512x512 white PNG with a red square from (128, 64) to (320, 256), as a data URL. TypeSafe refuses
 * a 64x64 image with "Invalid image dimensions" (observed 2026-12-20).
 */
function redSquarePng(): string {
  const size = 512;
  const crc = (bytes: Buffer): number => {
    let c = ~0;
    for (const byte of bytes) {
      c ^= byte;
      for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc(body));
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows: number[] = [];
  for (let y = 0; y < size; y++) {
    rows.push(0);
    for (let x = 0; x < size; x++) {
      const red = x >= 128 && x < 320 && y >= 64 && y < 256;
      rows.push(255, red ? 0 : 255, red ? 0 : 255);
    }
  }
  const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.from(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

for (const provider of PROVIDERS) {
  describe.skipIf(!enabled(provider))(`live: ${provider} decisions`, () => {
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

      for (const outcome of outcomes) if (!outcome.ok) throw outcome.error;
      const [refund, team] = outcomes;
      expect(refund?.ok && refund.result.value).toBe(true);
      expect(team?.ok && team.result.value).toBe("billing");
    });

    it("routes the ticket through a Classifier with this provider as its backend", async () => {
      const triage = Classifier.create({
        id: "triage",
        backend: ClassifierBackend.native({ provider }),
        questions: {
          refund: { kind: "boolean", question: "The customer is asking for a refund." },
          team: {
            kind: "choice",
            question: "Which team should handle this ticket?",
            options: { billing: "Payments and refunds.", technical: "Bugs and outages." },
          },
        },
      });

      const result = await triage.decide({ state: TICKET });

      expect(result.answers.team).toMatchObject({ type: "answer", value: "billing" });
      expect(result.usage.inputTokens).toBeGreaterThan(0);
    });
  });
}

describe.skipIf(!enabled("typesafe"))("live: typesafe box", () => {
  it("places a box around the red square of a drawn image", async () => {
    const result = await evaluateNativeDecision(
      { kind: "box", question: "Where is the red square?" },
      { provider: "typesafe", images: [redSquarePng()] },
    );

    // The square spans x 0.25 to 0.625 and y 0.125 to 0.5 of the image; the box must hold its
    // center and stay within a margin of its edges.
    const box = result.value;
    expect(box.left).toBeLessThan(0.44);
    expect(box.right).toBeGreaterThan(0.44);
    expect(box.top).toBeLessThan(0.31);
    expect(box.bottom).toBeGreaterThan(0.31);
    expect(box.left).toBeGreaterThan(0.1);
    expect(box.bottom).toBeLessThan(0.7);
  });
});
