/**
 * `QdrantVectorStore` against a Qdrant server. The cases run when `LOOPZERO_QDRANT_CONTRACT_URL`
 * names one (CI starts Qdrant in a container) and skip otherwise. `LOOPZERO_CONTRACT_REQUIRED=1`
 * turns the skip into a failure.
 */
import { vectorStoreConformanceCases } from "loopzero-sdk/testing";
import { describe, expect, it } from "vitest";

import { QdrantVectorStore } from "../src/index.js";

const URL = (process.env.LOOPZERO_QDRANT_CONTRACT_URL ?? "").trim();
if (URL === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error("LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_QDRANT_CONTRACT_URL is not set");
}

describe.skipIf(URL === "")("QdrantVectorStore against a Qdrant server", () => {
  describe("the vector store conformance suite", () => {
    const factory = {
      create: async () => new QdrantVectorStore({ clientParams: { url: URL } }),
    };
    for (const c of vectorStoreConformanceCases(factory)) it(c.name, c.run);
  });

  it("keeps two stores with different prefixes apart", async () => {
    const a = new QdrantVectorStore({ clientParams: { url: URL }, collectionPrefix: "a_" });
    const b = new QdrantVectorStore({ clientParams: { url: URL }, collectionPrefix: "b_" });
    const index = `prefixed-${Date.now().toString(36)}`;
    await a.upsert(index, [{ id: "only-a", vector: [1, 0], text: "a" }]);

    expect(await b.query(index, { vector: [1, 0] })).toEqual([]);
    await a.deleteIndex(index);
  });
});

describe("QdrantVectorStore options", () => {
  it("refuses a client and client parameters together", async () => {
    const { QdrantClient } = await import("@qdrant/js-client-rest");
    expect(() => new QdrantVectorStore({ client: new QdrantClient({}), clientParams: {} })).toThrow(
      /not both/,
    );
  });
});
