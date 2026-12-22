/**
 * `ChromaVectorStore` against a Chroma server. The cases run when `LOOPZERO_CHROMA_CONTRACT_URL`
 * names one (CI starts Chroma in a container) and skip otherwise. `LOOPZERO_CONTRACT_REQUIRED=1`
 * turns the skip into a failure.
 */
import { vectorStoreConformanceCases } from "loopzero-sdk/testing";
import { describe, expect, it } from "vitest";

import { ChromaVectorStore } from "../src/index.js";

const URL = (process.env.LOOPZERO_CHROMA_CONTRACT_URL ?? "").trim();
const clientArgs =
  URL === ""
    ? {}
    : (() => {
        const url = new globalThis.URL(URL);
        return { host: url.hostname, port: Number(url.port), ssl: url.protocol === "https:" };
      })();
if (URL === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error("LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_CHROMA_CONTRACT_URL is not set");
}

describe.skipIf(URL === "")("ChromaVectorStore against a Chroma server", () => {
  describe("the vector store conformance suite", () => {
    const factory = {
      create: async () => new ChromaVectorStore({ clientArgs }),
    };
    for (const c of vectorStoreConformanceCases(factory)) it(c.name, c.run);
  });

  it("keeps two stores with different prefixes apart", async () => {
    const a = new ChromaVectorStore({ clientArgs, collectionPrefix: "a-" });
    const b = new ChromaVectorStore({ clientArgs, collectionPrefix: "b-" });
    const index = `prefixed-${Date.now().toString(36)}`;
    await a.upsert(index, [{ id: "only-a", vector: [1, 0], text: "a" }]);

    expect(await b.query(index, { vector: [1, 0] })).toEqual([]);
    await a.deleteIndex(index);
  });
});

describe("ChromaVectorStore options", () => {
  it("refuses a client and client arguments together", async () => {
    const { ChromaClient } = await import("chromadb");
    expect(() => new ChromaVectorStore({ client: new ChromaClient(), clientArgs: {} })).toThrow(
      /not both/,
    );
  });
});
