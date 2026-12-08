/**
 * Levanto's Sage `POST /decide` against the hosted endpoint: a sort, tags on text, and a yes/no,
 * a choice and a score about an image through `evaluateNativeDecisions`.
 *
 * Skipped unless `LOOPZERO_LIVE_LEVANTO=1` and `LEVANTO_API_KEY` are set. Each run is billed by
 * Levanto on input tokens, image tokens included. First run on 2026-12-07, with a new account's
 * free credit: all three passed on `levanto-sage-2`.
 *
 *   LOOPZERO_LIVE_LEVANTO=1 LEVANTO_API_KEY=lv_live_... \
 *     pnpm --filter=loopzero-sdk exec vitest run tests/integration/live/levanto-sage-live.test.ts
 */

import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import {
  evaluateNativeDecisions,
  sortLevantoItems,
  tagLevantoContent,
} from "../../../src/decision.js";

const enabled =
  process.env.LOOPZERO_LIVE_LEVANTO === "1" && process.env.LEVANTO_API_KEY !== undefined;

/** A solid red PNG of 64 x 64, encoded by hand so the test needs no image library. */
function redPng(): string {
  const side = 64;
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
  header.writeUInt32BE(side, 0);
  header.writeUInt32BE(side, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(side * 3, Buffer.from([220, 20, 20]))]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: side }, () => row)));
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", pixels),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

describe.skipIf(!enabled)("live: Levanto Sage /decide", () => {
  it("ranks a list with every id once, the outage first", async () => {
    const result = await sortLevantoItems({
      instructions: "Sort by operational urgency, most urgent first.",
      items: {
        typo: "Spelling mistake on the FAQ page.",
        db_down: "Primary production database is unreachable.",
        pricing: "Prospect asking about Enterprise pricing.",
      },
    });

    expect([...result.order].sort()).toEqual(["db_down", "pricing", "typo"]);
    expect(result.order[0]).toBe("db_down");
  }, 60_000);

  it("tags a self-promoting post as promotion", async () => {
    const result = await tagLevantoContent({
      instructions: "Tag the moderation issues in this post.",
      content:
        "Post in a musicians' forum: I run a small studio that helps indie artists grow. First month half price, DM me.",
      tags: {
        promotion: "promotion: advertises the poster's own product or service",
        harassment: "harassment: insults or threatens another member",
      },
    });

    expect(result.tags.promotion?.applies).toBe(true);
    expect(result.tags.harassment?.applies).toBe(false);
  }, 60_000);

  it("answers a yes/no, a choice and a score about a red image", async () => {
    const outcomes = await evaluateNativeDecisions(
      [
        { kind: "boolean", question: "Is the image mostly red?" },
        {
          kind: "choice",
          question: "What colour is the image?",
          options: ["red", "green", "blue"],
        },
        { kind: "score", question: "How saturated is the colour?", min: 1, max: 3, integer: true },
      ],
      { provider: "levanto", images: [redPng()] },
    );

    expect(outcomes.map((outcome) => outcome.ok)).toEqual([true, true, true]);
    expect(outcomes[0]).toMatchObject({ result: { value: true } });
    expect(outcomes[1]).toMatchObject({ result: { value: "red" } });
  }, 120_000);
});
