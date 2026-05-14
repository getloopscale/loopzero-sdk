import { describe, expect, it } from "vitest";

import { LoopZero } from "../../src/index.js";
import meGolden from "../golden/loopzero/me.json";
import modelsGolden from "../golden/loopzero/models.json";
import repositoriesGolden from "../golden/loopzero/repositories.json";
import { normalizeForGolden } from "../helpers/normalize.js";

describe("LoopZero account and catalog contract", () => {
  it("returns the API key identity from LoopZero.me", async () => {
    const me = await LoopZero.me({ apiKey: "loopzero_test_contract_key" });

    expect(normalizeForGolden(me)).toEqual(meGolden);
  });

  it("returns model catalog entries with parameter and variant contracts", async () => {
    const models = await LoopZero.models.list({ apiKey: "loopzero_test_contract_key" });

    expect(normalizeForGolden(models)).toEqual(modelsGolden);
  });

  it("returns connected repositories as stable GitHub URLs", async () => {
    const repositories = await LoopZero.repositories.list({ apiKey: "loopzero_test_contract_key" });

    expect(normalizeForGolden(repositories)).toEqual(repositoriesGolden);
  });

  it("rejects missing or invalid apiKey with AuthenticationError", async () => {
    await expect(LoopZero.me({ apiKey: "invalid" })).rejects.toMatchObject({
      name: "AuthenticationError",
      isRetryable: false,
      code: expect.any(String),
    });
  });
});
