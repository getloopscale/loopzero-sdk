/**
 * The MongoDB stores against a MongoDB server. The cases run when `LOOPZERO_MONGODB_CONTRACT_URL`
 * names one (CI starts MongoDB in a container) and skip otherwise. `LOOPZERO_CONTRACT_REQUIRED=1`
 * turns the skip into a failure.
 */
import { sessionStoreConformanceCases, vectorStoreConformanceCases } from "loopzero-sdk/testing";
import { MongoClient } from "mongodb";
import { describe, expect, it } from "vitest";

import { MongoSessionStore, MongoStorageError, MongoVectorStore } from "../src/index.js";

const URL = (process.env.LOOPZERO_MONGODB_CONTRACT_URL ?? "").trim();
if (URL === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error("LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_MONGODB_CONTRACT_URL is not set");
}
const DATABASE = "loopzero_contract";
const UNREACHABLE = {
  url: "mongodb://127.0.0.1:1",
  clientOptions: { serverSelectionTimeoutMS: 300 },
};

describe.skipIf(URL === "")("MongoSessionStore against a MongoDB server", () => {
  describe("the session store conformance suite", () => {
    const factory = {
      create: async () => new MongoSessionStore({ url: URL, database: DATABASE }),
      createUnreachable: async () => new MongoSessionStore(UNREACHABLE),
      sharesBackend: true,
    };
    for (const c of sessionStoreConformanceCases(factory)) {
      if (c.skipReason === undefined) it(c.name, c.run);
      else it.skip(`${c.name} (${c.skipReason})`, c.run);
    }
  });

  it("rejects a read of an unreachable server with MongoStorageError", async () => {
    const store = new MongoSessionStore(UNREACHABLE);
    const read = store.readRecords("agent");

    await expect(read).rejects.toBeInstanceOf(MongoStorageError);
    await expect(read).rejects.toMatchObject({ operation: "readRecords", isRetryable: true });
    await store.dispose();
  });

  it("lets a second store take a lease its holder stopped renewing", async () => {
    const agentId = `lease-expiry-${Date.now().toString(36)}`;
    // A holder that died: its lease document is there, and nothing renews it.
    const raw = new MongoClient(URL);
    await raw
      .db(DATABASE)
      .collection("loopzero_session_leases")
      .insertOne({
        _id: agentId as never,
        token: "dead-holder",
        expiresAt: new Date(Date.now() + 300),
      });
    await raw.close();
    const next = new MongoSessionStore({
      url: URL,
      database: DATABASE,
      lease: { ttlMs: 300, renewEveryMs: 100 },
    });
    await expect(next.acquire(agentId)).rejects.toMatchObject({ name: "SessionBusyError" });

    await new Promise((resolve) => setTimeout(resolve, 400));

    await expect(next.acquire(agentId)).resolves.toBeUndefined();
    await next.dispose();
  });

  it("keeps the order of batches two stores append at once", async () => {
    const agentId = `concurrent-${Date.now().toString(36)}`;
    const a = new MongoSessionStore({ url: URL, database: DATABASE });
    const b = new MongoSessionStore({ url: URL, database: DATABASE });
    const batch = (prefix: string) =>
      [0, 1, 2].map((i) => ({
        type: "user" as const,
        uuid: `${prefix}-${i}`,
        parentUuid: null,
        sessionId: "s",
        timestamp: "2026-12-22T00:00:00.000Z",
        message: { role: "user" as const, content: [{ type: "text" as const, text: prefix }] },
      }));

    await Promise.all([a.appendRecords(agentId, batch("a")), b.appendRecords(agentId, batch("b"))]);

    const uuids = (await a.readRecords(agentId)).map((r) => (r as { uuid: string }).uuid);
    const first = uuids.slice(0, 3).join(",");
    expect(["a-0,a-1,a-2", "b-0,b-1,b-2"]).toContain(first);
    expect(uuids).toHaveLength(6);
    await a.dispose();
    await b.dispose();
  });
});

describe.skipIf(URL === "")("MongoVectorStore against a MongoDB server", () => {
  describe("the vector store conformance suite", () => {
    const factory = {
      create: async () => new MongoVectorStore({ url: URL, database: DATABASE }),
      dispose: (store: MongoVectorStore) => store.dispose(),
    };
    for (const c of vectorStoreConformanceCases(factory)) it(c.name, c.run);
  });
});

describe("MongoDB store options", () => {
  it("refuses a client together with a URL", () => {
    expect(
      () =>
        new MongoSessionStore({
          url: "mongodb://localhost",
          client: new MongoClient("mongodb://x"),
        }),
    ).toThrow(/exactly one/);
  });
});
