import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
/**
 * The Redis stores against a Redis or Valkey server. The cases run when
 * `LOOPZERO_REDIS_CONTRACT_URL` names one (CI starts Redis 8 and Valkey in containers) and skip
 * otherwise. `LOOPZERO_CONTRACT_REQUIRED=1` turns the skip into a failure.
 */
import { sessionStoreConformanceCases, vectorStoreConformanceCases } from "loopzero-sdk/testing";
import { createClient } from "redis";
import { describe, expect, it } from "vitest";

import { RedisSessionStore, RedisStorageError, RedisVectorStore } from "../src/index.js";

const URL = (process.env.LOOPZERO_REDIS_CONTRACT_URL ?? "").trim();
if (URL === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error("LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_REDIS_CONTRACT_URL is not set");
}
/** Set to `0` against a server with no search module: the session cases still run. */
const VECTORS = process.env.LOOPZERO_REDIS_CONTRACT_VECTORS !== "0";

describe.skipIf(URL === "")("RedisSessionStore against a Redis server", () => {
  describe("the session store conformance suite", () => {
    const factory = {
      create: async () => new RedisSessionStore({ url: URL, keyPrefix: "lz-contract:" }),
      createUnreachable: async () =>
        new RedisSessionStore({
          url: "redis://127.0.0.1:1",
          clientOptions: { socket: { reconnectStrategy: false } },
        }),
      sharesBackend: true,
    };
    for (const c of sessionStoreConformanceCases(factory)) {
      if (c.skipReason === undefined) it(c.name, c.run);
      else it.skip(`${c.name} (${c.skipReason})`, c.run);
    }
  });

  it("rejects a read of an unreachable server with RedisStorageError", async () => {
    const store = new RedisSessionStore({
      url: "redis://127.0.0.1:1",
      clientOptions: { socket: { reconnectStrategy: false } },
    });
    const read = store.readRecords("agent");

    await expect(read).rejects.toBeInstanceOf(RedisStorageError);
    await expect(read).rejects.toMatchObject({ operation: "readRecords", isRetryable: true });
    await store.dispose();
  });

  it("lets a second store take a lease its holder stopped renewing", async () => {
    const agentId = `lease-expiry-${Date.now().toString(36)}`;
    // A holder that died: its lease key is in Redis, and nothing renews it.
    const raw = createClient({ url: URL });
    await raw.connect();
    await raw.set(`loopzero:session:lease:${agentId}`, "dead-holder", { PX: 300 });
    await raw.close();
    const next = new RedisSessionStore({ url: URL, lease: { ttlMs: 300, renewEveryMs: 100 } });
    await expect(next.acquire(agentId)).rejects.toMatchObject({ name: "SessionBusyError" });

    await new Promise((resolve) => setTimeout(resolve, 400));

    await expect(next.acquire(agentId)).resolves.toBeUndefined();
    await next.dispose();
  });
});

describe.skipIf(URL === "" || !VECTORS)("RedisVectorStore against a Redis server", () => {
  describe("the vector store conformance suite", () => {
    const factory = {
      create: async () => new RedisVectorStore({ url: URL, keyPrefix: "lz-contract:" }),
      dispose: (store: RedisVectorStore) => store.dispose(),
    };
    for (const c of vectorStoreConformanceCases(factory)) it(c.name, c.run);
  });

  it("keeps an index apart from one whose name extends it", async () => {
    const store = new RedisVectorStore({ url: URL });
    const index = `nested-${Date.now().toString(36)}`;
    await store.upsert(`${index}:child`, [{ id: "child", vector: [1, 0], text: "child" }]);
    await store.upsert(index, [{ id: "parent", vector: [1, 0], text: "parent" }]);

    await store.deleteIndex(index);

    expect((await store.query(`${index}:child`, { vector: [1, 0] })).map((m) => m.id)).toEqual([
      "child",
    ]);
    await store.deleteIndex(`${index}:child`);
    await store.dispose();
  });

  it("reads search results from a client that speaks RESP2", async () => {
    const client = createClient({ url: URL, RESP: 2 });
    const store = new RedisVectorStore({ client });
    const index = `resp2-${Date.now().toString(36)}`;
    await store.upsert(index, [
      { id: "near", vector: [1, 0], text: "near", metadata: { lang: "en" } },
      { id: "far", vector: [0, 1], text: "far" },
    ]);

    const matches = await store.query(index, { vector: [1, 0] });

    expect(matches.map((m) => [m.id, Math.round(m.score * 1000) / 1000, m.metadata])).toEqual([
      ["near", 1, { lang: "en" }],
      ["far", 0, {}],
    ]);
    await store.deleteIndex(index);
    await client.close();
  });
});

describe("Redis store options", () => {
  it("marks a connection the server dropped as retryable", async () => {
    // A server that accepts the connection and closes it at once: the client sees the socket close.
    const server = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const store = new RedisSessionStore({
      url: `redis://127.0.0.1:${String(port)}`,
      clientOptions: { socket: { reconnectStrategy: false } },
    });
    try {
      const read = store.readRecords("agent");
      await expect(read).rejects.toBeInstanceOf(RedisStorageError);
      await expect(read).rejects.toMatchObject({ operation: "readRecords", isRetryable: true });
    } finally {
      await store.dispose();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("refuses a client together with a URL", () => {
    expect(
      () =>
        new RedisSessionStore({
          url: "redis://localhost",
          client: {
            isOpen: true,
            connect: async () => undefined,
            sendCommand: async <T>() => undefined as T,
          },
        }),
    ).toThrow(/exactly one way/);
  });
});
