/**
 * `ElasticsearchVectorStore` against an Elasticsearch server. The cases run when
 * `LOOPZERO_ELASTICSEARCH_CONTRACT_URL` names one (CI starts Elasticsearch in a container) and skip
 * otherwise. `LOOPZERO_CONTRACT_REQUIRED=1` turns the skip into a failure.
 */
import { vectorStoreConformanceCases } from "loopzero-sdk/testing";
import { describe, expect, it } from "vitest";

import { ElasticsearchVectorStore } from "../src/index.js";

const URL = (process.env.LOOPZERO_ELASTICSEARCH_CONTRACT_URL ?? "").trim();
if (URL === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error(
    "LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_ELASTICSEARCH_CONTRACT_URL is not set",
  );
}

describe.skipIf(URL === "")("ElasticsearchVectorStore against an Elasticsearch server", () => {
  describe("the vector store conformance suite", () => {
    const factory = {
      create: async () => new ElasticsearchVectorStore({ clientOptions: { node: URL } }),
    };
    for (const c of vectorStoreConformanceCases(factory)) it(c.name, c.run);
  });

  it("finds a record the moment its upsert resolves", async () => {
    const store = new ElasticsearchVectorStore({ clientOptions: { node: URL } });
    const index = `visible-${Date.now().toString(36)}`;

    await store.upsert(index, [{ id: "fresh", vector: [1, 0], text: "fresh" }]);

    expect((await store.query(index, { vector: [1, 0] })).map((m) => m.id)).toEqual(["fresh"]);
    await store.deleteIndex(index);
  });
});

describe("ElasticsearchVectorStore options", () => {
  it("refuses a client and client options together", async () => {
    const { Client } = await import("@elastic/elasticsearch");
    expect(
      () =>
        new ElasticsearchVectorStore({
          client: new Client({ node: "http://x" }),
          clientOptions: {},
        }),
    ).toThrow(/not both/);
  });
});
