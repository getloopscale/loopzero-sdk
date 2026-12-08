/**
 * `LoopZero.models.list({ provider: "requesty" })` against Requesty's real managed listing.
 *
 * `GET https://router.requesty.ai/v1/models/managed` needs no key, so this runs with only
 * `LOOPZERO_LIVE_REQUESTY=1`. First run on 2026-12-07, with `loopzero-sdk` 0.3.0 from npm: 212
 * models, 67 of them `@eu` ids. The counts change as Requesty adds and retires models, so the
 * assertions check the shape and the `@eu` ids being kept, not the numbers.
 *
 *   LOOPZERO_LIVE_REQUESTY=1 \
 *     pnpm --filter=loopzero-sdk exec vitest run tests/integration/live/requesty-managed-models-live.test.ts
 */

import { describe, expect, it } from "vitest";

import { LoopZero } from "../../../src/index.js";

const enabled = process.env.LOOPZERO_LIVE_REQUESTY === "1";

describe.skipIf(!enabled)("live: requesty managed models", () => {
  it("lists the managed chat models with prices and keeps the @eu ids", async () => {
    const models = await LoopZero.models.list({ provider: "requesty" });

    expect(models.length).toBeGreaterThan(10);
    expect(new Set(models.map((model) => model.id)).size).toBe(models.length);
    expect(models.some((model) => model.id.endsWith("@eu"))).toBe(true);
    const priced = models.filter((model) => model.costPerMillionTokens !== undefined);
    expect(priced.length).toBeGreaterThan(0);
    for (const model of priced) {
      expect(model.costPerMillionTokens?.input).toBeGreaterThanOrEqual(0);
      expect(model.costPerMillionTokens?.output).toBeGreaterThanOrEqual(0);
    }
  });
});
