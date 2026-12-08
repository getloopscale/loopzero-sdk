/**
 * `evaluateLiquidDecisions` and `estimateLiquidNumber` against Liquid AI's hosted `/systemone` endpoint.
 *
 * Skipped unless `LOOPZERO_LIVE_LIQUID=1` and `LIQUID_API_KEY` are set. The model is
 * `LOOPZERO_LIQUID_MODEL`, `d1.2` by default. Each run is billed by Liquid on input tokens. First
 * run on 2026-12-07, with a new account's free credit: passed on `d1.2` and on `d1.3-ultra`. The
 * image and number estimate cases were added later that day and passed on `d1.2`.
 *
 *   LOOPZERO_LIVE_LIQUID=1 LIQUID_API_KEY=liquid_... \
 *     pnpm --filter=loopzero-sdk exec vitest run tests/integration/live/liquid-decision-live.test.ts
 */

import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import {
  estimateLiquidNumber,
  evaluateLiquidDecision,
  evaluateLiquidDecisions,
} from "../../../src/decision.js";

const enabled =
  process.env.LOOPZERO_LIVE_LIQUID === "1" && process.env.LIQUID_API_KEY !== undefined;
const model = process.env.LOOPZERO_LIQUID_MODEL ?? "d1.2";

/** A solid red PNG of `width` x `height`, encoded by hand so the test needs no image library. */
function redPng(width: number, height: number): string {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer): number => {
    let c = 0xffffffff;
    for (const byte of bytes) c = (crcTable[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer): Buffer => {
    const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(typed));
    return Buffer.concat([length, typed, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, Buffer.from([255, 0, 0]))]);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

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

  it("answers about an image at Liquid's 100-to-1 aspect limit", async () => {
    const result = await evaluateLiquidDecision(
      { kind: "boolean", question: "Is the picture red?", context: "A picture." },
      { model, images: [redPng(100, 1)] },
    );

    expect(result.value).toBe(true);
    expect(result.usage.inputTokens).toBeGreaterThan(0);
  });

  it("estimates a number with a median inside its interval", async () => {
    const estimate = await estimateLiquidNumber(
      {
        question: "How many minutes does a support agent need to answer this ticket?",
        context: "Customer: I was charged twice for order 1042. Please refund one charge.",
        min: 0,
        max: 120,
      },
      { model },
    );

    const [low, high] = estimate.interval;
    expect(low).toBeLessThanOrEqual(estimate.value);
    expect(estimate.value).toBeLessThanOrEqual(high);
    expect(estimate.value).toBeGreaterThanOrEqual(0);
    expect(estimate.value).toBeLessThanOrEqual(120);
  }, 60_000);
});
