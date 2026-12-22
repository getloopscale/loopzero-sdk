/**
 * `WeaviateVectorStore` against a Weaviate server. The cases run when
 * `LOOPZERO_WEAVIATE_CONTRACT_URL` names its HTTP endpoint (CI starts Weaviate in a container, with
 * gRPC on `LOOPZERO_WEAVIATE_CONTRACT_GRPC_PORT`, default 50051) and skip otherwise.
 * `LOOPZERO_CONTRACT_REQUIRED=1` turns the skip into a failure.
 */
import { createServer } from "node:net";

import { VectorStoreError } from "loopzero-sdk";
import { vectorStoreConformanceCases } from "loopzero-sdk/testing";
import { afterAll, describe, expect, it } from "vitest";
import weaviate, { type WeaviateClient } from "weaviate-client";

import { WeaviateVectorStore } from "../src/index.js";

const URL = (process.env.LOOPZERO_WEAVIATE_CONTRACT_URL ?? "").trim();
if (URL === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error("LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_WEAVIATE_CONTRACT_URL is not set");
}

let client: Promise<WeaviateClient> | undefined;
function connect(): Promise<WeaviateClient> {
  if (client === undefined) {
    const url = new globalThis.URL(URL);
    client = weaviate.connectToLocal({
      host: url.hostname,
      port: Number(url.port),
      grpcPort: Number(process.env.LOOPZERO_WEAVIATE_CONTRACT_GRPC_PORT ?? 50051),
    });
  }
  return client;
}

describe.skipIf(URL === "")("WeaviateVectorStore against a Weaviate server", () => {
  afterAll(async () => {
    await (await connect()).close();
  });

  describe("the vector store conformance suite", () => {
    const factory = { create: async () => new WeaviateVectorStore({ client: connect() }) };
    for (const c of vectorStoreConformanceCases(factory)) it(c.name, c.run);
  });

  it("keeps two indexes whose names differ only in punctuation apart", async () => {
    const store = new WeaviateVectorStore({ client: connect() });
    const stamp = Date.now().toString(36);
    await store.upsert(`docs-${stamp}`, [{ id: "dash", vector: [1, 0], text: "dash" }]);

    expect(await store.query(`docs.${stamp}`, { vector: [1, 0] })).toEqual([]);
    await store.deleteIndex(`docs-${stamp}`);
  });
});

describe("WeaviateVectorStore options", () => {
  it("rejects a call to an unreachable server with a retryable VectorStoreError", async () => {
    const client = weaviate.connectToCustom({
      httpHost: "127.0.0.1",
      httpPort: await closedPort(),
      grpcHost: "127.0.0.1",
      grpcPort: await closedPort(),
    });
    client.catch(() => undefined);
    const store = new WeaviateVectorStore({ client });

    const query = store.query("docs", { vector: [1, 0] });

    await expect(query).rejects.toBeInstanceOf(VectorStoreError);
    await expect(query).rejects.toMatchObject({
      operation: "query",
      index: "docs",
      isRetryable: true,
    });
  });

  it("refuses a collection prefix Weaviate would not take", () => {
    expect(
      () =>
        new WeaviateVectorStore({
          client: new Promise(() => undefined),
          collectionPrefix: "agent-",
        }),
    ).toThrow(/capital letter/);
  });
});

/** A local port nothing listens on: one the system gave a server, closed again. */
async function closedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}
