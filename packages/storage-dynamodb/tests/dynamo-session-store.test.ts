/**
 * `DynamoSessionStore` against DynamoDB Local. The cases run when
 * `LOOPZERO_DYNAMODB_CONTRACT_ENDPOINT` names one (CI starts `amazon/dynamodb-local` in a container)
 * and skip otherwise. `LOOPZERO_CONTRACT_REQUIRED=1` turns the skip into a failure.
 */
import { DynamoDBClient, PutItemCommand } from "@aws-sdk/client-dynamodb";
import { sessionStoreConformanceCases } from "loopzero-sdk/testing";
import { describe, expect, it } from "vitest";

import { DynamoSessionStore, DynamoStorageError } from "../src/index.js";

const ENDPOINT = (process.env.LOOPZERO_DYNAMODB_CONTRACT_ENDPOINT ?? "").trim();
if (ENDPOINT === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error(
    "LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_DYNAMODB_CONTRACT_ENDPOINT is not set",
  );
}
const clientConfig = {
  endpoint: ENDPOINT,
  region: "us-east-1",
  credentials: { accessKeyId: "local", secretAccessKey: "local" },
};
const TABLE = "loopzero_contract_sessions";

function record(uuid: string, text: string) {
  return {
    type: "user" as const,
    uuid,
    parentUuid: null,
    sessionId: "s",
    timestamp: "2026-12-22T00:00:00.000Z",
    message: { role: "user" as const, content: [{ type: "text" as const, text }] },
  };
}

describe.skipIf(ENDPOINT === "")("DynamoSessionStore against DynamoDB Local", () => {
  describe("the session store conformance suite", () => {
    const factory = {
      create: async () =>
        new DynamoSessionStore({ clientConfig, tableName: TABLE, createTable: true }),
      createUnreachable: async () =>
        new DynamoSessionStore({
          clientConfig: { ...clientConfig, endpoint: "http://127.0.0.1:1", maxAttempts: 1 },
        }),
      sharesBackend: true,
    };
    for (const c of sessionStoreConformanceCases(factory)) {
      if (c.skipReason === undefined) it(c.name, c.run);
      else it.skip(`${c.name} (${c.skipReason})`, c.run);
    }
  });

  it("rejects a read of an unreachable endpoint with DynamoStorageError", async () => {
    const store = new DynamoSessionStore({
      clientConfig: { ...clientConfig, endpoint: "http://127.0.0.1:1", maxAttempts: 1 },
    });
    const read = store.readRecords("agent");

    await expect(read).rejects.toBeInstanceOf(DynamoStorageError);
    await expect(read).rejects.toMatchObject({ operation: "readRecords", isRetryable: true });
    await store.dispose();
  });

  it("stores a batch larger than one item can hold and reads it back exactly", async () => {
    const store = new DynamoSessionStore({ clientConfig, tableName: TABLE, createTable: true });
    const agentId = `large-${Date.now().toString(36)}`;
    // About 1.2 MB of text with characters of one to four UTF-8 bytes, across several items.
    const big = [record("big-0", "ação 🚀 ".repeat(60_000)), record("big-1", "x".repeat(500_000))];

    await store.appendRecords(agentId, big);

    expect(await store.readRecords(agentId)).toEqual(big);
    await store.dispose();
  });

  it("skips a batch whose marker was never written", async () => {
    const store = new DynamoSessionStore({ clientConfig, tableName: TABLE, createTable: true });
    const agentId = `torn-${Date.now().toString(36)}`;
    await store.appendRecords(agentId, [record("whole", "whole")]);
    // A writer that died after its chunks and before its marker.
    const raw = new DynamoDBClient(clientConfig);
    await raw.send(
      new PutItemCommand({
        TableName: TABLE,
        Item: {
          pk: { S: `agent#${agentId}` },
          sk: { S: "b#000000000002#000000" },
          chunk: { B: Buffer.from(JSON.stringify([JSON.stringify(record("torn", "torn"))])) },
        },
      }),
    );
    raw.destroy();

    expect((await store.readRecords(agentId)).map((r) => (r as { uuid: string }).uuid)).toEqual([
      "whole",
    ]);
    await store.dispose();
  });

  it("lets a second store take a lease its holder stopped renewing", async () => {
    const agentId = `lease-expiry-${Date.now().toString(36)}`;
    const raw = new DynamoDBClient(clientConfig);
    await raw.send(
      new PutItemCommand({
        TableName: TABLE,
        Item: {
          pk: { S: `agent#${agentId}` },
          sk: { S: "lease" },
          token: { S: "dead-holder" },
          expiresAt: { N: String(Date.now() + 300) },
        },
      }),
    );
    raw.destroy();
    const next = new DynamoSessionStore({
      clientConfig,
      tableName: TABLE,
      lease: { ttlMs: 300, renewEveryMs: 100 },
    });
    await expect(next.acquire(agentId)).rejects.toMatchObject({ name: "SessionBusyError" });

    await new Promise((resolve) => setTimeout(resolve, 400));

    await expect(next.acquire(agentId)).resolves.toBeUndefined();
    await next.dispose();
  });
});

describe("DynamoSessionStore options", () => {
  it("refuses a client together with client configuration", () => {
    expect(
      () => new DynamoSessionStore({ client: new DynamoDBClient({}), clientConfig: {} }),
    ).toThrow(/not both/);
  });
});
