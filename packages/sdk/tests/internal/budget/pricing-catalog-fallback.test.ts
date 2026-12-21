import { beforeEach, describe, expect, it } from "vitest";

import { getPricingEntry } from "../../../src/internal/budget/pricing-registry.js";
import {
  _resetModelInfoIndexForTests,
  getCatalogModelInfo,
  listModelInfoKeys,
} from "../../../src/internal/providers/catalog-loader.js";

/**
 * M44 T1.2 — pricing step-5 catalog fallback (ADR D3: feeds, never replaces). LiteLLM entries keep absolute
 * precedence; a total miss consults the catalog cost with honest provenance; no fabricated zeros.
 */

beforeEach(() => _resetModelInfoIndexForTests());

describe("M44 — getPricingEntry step-5 catalog fallback", () => {
  it("LiteLLM hit is unchanged (absolute precedence, litellm provenance)", () => {
    const e = getPricingEntry({ provider: "openai", model: "gpt-4o" });
    expect(e).toBeDefined();
    expect(e?.pricingVersion).not.toBe("catalog-vendored"); // the snapshot wins
  });

  it("total LiteLLM miss resolves from the catalog with pricingVersion catalog-vendored", () => {
    // claude-haiku-4-5-20251001 is vendored in the catalog (builtin fallback model); pick one absent
    // from pricing-data.json — find a catalog key with cost that pricing-data misses
    const key = listModelInfoKeys().find((k) => {
      const [prov, ...m] = k.split("/");
      const cost = getCatalogModelInfo(k)?.cost;
      if (cost === undefined) return false;
      const litellm = getPricingEntry({ provider: prov!, model: m.join("/") });
      return litellm === undefined || litellm.pricingVersion === "catalog-vendored";
    });
    expect(key).toBeDefined();
    const [prov, ...m] = key!.split("/");
    const e = getPricingEntry({ provider: prov!, model: m.join("/") });
    expect(e).toBeDefined();
    expect(e?.pricingVersion).toBe("catalog-vendored");
    expect(e?.inputCostPerMillion).toBeGreaterThanOrEqual(0);
  });

  it("miss in BOTH sources still returns undefined (no fabricated zeros)", () => {
    expect(getPricingEntry({ provider: "nope", model: "not-a-model" })).toBeUndefined();
  });
});
