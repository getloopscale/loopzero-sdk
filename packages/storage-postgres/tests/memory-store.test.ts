/**
 * `PostgresMemory` against a real PostgreSQL with pgvector: keyword, vector and hybrid recall, scope
 * isolation, the rest of the `MemoryAdapter` contract, and the typed failures.
 */
import { Agent, MemoryAdapterError, type MemoryContext, type MemoryId } from "loopzero-sdk";
import { afterAll, describe, expect, it } from "vitest";

import { PostgresMemory, PostgresSchemaTooNewError, postgresMemory } from "../src/index.js";
import { conceptEmbedder } from "./_concept-embedder.js";
import {
  adminQuery,
  dropCreatedSchemas,
  freshSchemaName,
  NO_PG,
  PG_URL,
  UNREACHABLE_URL,
} from "./_postgres.js";

afterAll(dropCreatedSchemas);

const ALICE: MemoryContext = { userId: "alice" };

const open: PostgresMemory[] = [];
afterAll(async () => {
  for (const m of open.splice(0)) await m.dispose();
});

function memory(label: string, withEmbedder = false): PostgresMemory {
  const m = new PostgresMemory({
    connectionString: PG_URL,
    schemaName: freshSchemaName(label),
    ...(withEmbedder ? { embedder: conceptEmbedder() } : {}),
  });
  open.push(m);
  return m;
}

describe.skipIf(NO_PG)("PostgresMemory keyword search", () => {
  it("recalls the fact whose words match, best match first", async () => {
    const m = memory("kw");
    await m.write("Paulo drinks espresso every morning", ALICE);
    await m.write("The quarterly report is due on Friday", ALICE);
    await m.write("Espresso machine needs descaling, espresso tastes bitter", ALICE);

    const hits = await m.recall("espresso", ALICE, 5);

    expect(hits.map((h) => h.content)).toEqual([
      "Espresso machine needs descaling, espresso tastes bitter",
      "Paulo drinks espresso every morning",
    ]);
    expect(hits[0]?.score).toBeGreaterThan(hits[1]?.score ?? 1);
  });

  it("finds an identifier written with underscores and digits as it was stored", async () => {
    const m = memory("ident");
    await m.write("The deploy key is stored under PROJECT_KEY_2026", ALICE);

    const hits = await m.recall("PROJECT_KEY_2026", ALICE);

    expect(hits.map((h) => h.content)).toEqual(["The deploy key is stored under PROJECT_KEY_2026"]);
  });

  it("keeps one user's facts out of another user's recall", async () => {
    const m = memory("users");
    await m.write("alice likes jazz", ALICE);
    await m.write("bob likes jazz", { userId: "bob" });

    expect((await m.recall("jazz", ALICE)).map((h) => h.content)).toEqual(["alice likes jazz"]);
  });

  it("keeps a tenant's facts out of a recall made without that tenant", async () => {
    const m = memory("tenants");
    await m.write("tenant fact about jazz", { userId: "alice", tenantId: "acme" });
    await m.write("personal fact about jazz", ALICE);

    expect((await m.recall("jazz", ALICE)).map((h) => h.content)).toEqual([
      "personal fact about jazz",
    ]);
    expect(
      (await m.recall("jazz", { userId: "alice", tenantId: "acme" })).map((h) => h.content),
    ).toEqual(["tenant fact about jazz"]);
  });

  it("narrows a recall to the session named in the context", async () => {
    const m = memory("sessions");
    await m.write("session one mentions jazz", { userId: "alice", sessionId: "s1" });
    await m.write("session two mentions jazz", { userId: "alice", sessionId: "s2" });

    const scoped = await m.recall("jazz", { userId: "alice", sessionId: "s2" });
    const all = await m.recall("jazz", ALICE);

    expect(scoped.map((h) => h.content)).toEqual(["session two mentions jazz"]);
    expect(all).toHaveLength(2);
  });

  it("returns nothing for k = 0 or a blank query", async () => {
    const m = memory("empty_q");
    await m.write("anything at all", ALICE);

    expect(await m.recall("anything", ALICE, 0)).toEqual([]);
    expect(await m.recall("   ", ALICE)).toEqual([]);
  });

  it("stores a list of turns as one fact, one line per turn", async () => {
    const m = memory("turns");
    const id = await m.write(
      [
        { role: "user", content: "where is the meeting?" },
        { role: "assistant", content: "room 4" },
      ],
      ALICE,
    );

    expect((await m.get(id))?.content).toBe("user: where is the meeting?\nassistant: room 4");
  });
});

describe.skipIf(NO_PG)("PostgresMemory vector and hybrid search (pgvector)", () => {
  it("finds a fact that shares no word with the query through its vector", async () => {
    const m = memory("vector", true);
    await m.write("my car is red", ALICE);
    await m.write("the dog sleeps all day", ALICE);

    const hits = await m.recall("automobile", ALICE, 1);

    expect(hits.map((h) => h.content)).toEqual(["my car is red"]);
  });

  it("finds nothing for the same query without an embedder, as keyword search has no match", async () => {
    const m = memory("vector_ctl");
    await m.write("my car is red", ALICE);

    expect(await m.recall("automobile", ALICE, 1)).toEqual([]);
  });

  it("ranks a fact matched both by keyword and by vector above one matched by vector only", async () => {
    const m = memory("hybrid", true);
    await m.write("a vehicle was parked outside", ALICE);
    await m.write("my car broke down, the car is old", ALICE);

    const hits = await m.recall("car", ALICE, 2);

    expect(hits[0]?.content).toBe("my car broke down, the car is old");
    expect(hits[1]?.content).toBe("a vehicle was parked outside");
  });

  it("only compares vectors of the model the query was embedded with", async () => {
    const schemaName = freshSchemaName("models");
    const older = new PostgresMemory({
      connectionString: PG_URL,
      schemaName,
      embedder: conceptEmbedder("model-a"),
    });
    const newer = new PostgresMemory({
      connectionString: PG_URL,
      schemaName,
      embedder: conceptEmbedder("model-b"),
    });
    open.push(older, newer);
    await older.write("my car is red", ALICE);

    expect(await newer.recall("automobile", ALICE)).toEqual([]);
    expect((await older.recall("automobile", ALICE)).map((h) => h.content)).toEqual([
      "my car is red",
    ]);
  });

  it("reports facts and vectors per model in status", async () => {
    const m = memory("status", true);
    await m.write("one", ALICE);
    await m.write("two", ALICE);

    expect(await m.status()).toEqual({
      facts: 2,
      embeddings: [{ model: "concept-test-v1", dimension: 16, count: 2 }],
      vectorSearch: true,
      vectorIndex: "hnsw",
    });
  });

  it("refuses an embedder that returns a vector of the wrong length, storing nothing", async () => {
    const m = new PostgresMemory({
      connectionString: PG_URL,
      schemaName: freshSchemaName("bad_vec"),
      embedder: { model: "liar", dimension: 4, embed: async (t) => t.map(() => [1, 2]) },
    });
    open.push(m);

    const failure = await m.write("short vectors", ALICE).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(MemoryAdapterError);
    expect((failure as Error).message).toContain("not 4 finite numbers");
    expect(await m.status()).toMatchObject({ facts: 0 });
  });
});

describe.skipIf(NO_PG)("PostgresMemory adapter contract", () => {
  it("gets, lists in write order and deletes a fact by the id write returned", async () => {
    const m = memory("crud");
    const ids: MemoryId[] = [];
    for (const text of ["first", "second", "third"]) ids.push(await m.write(text, ALICE));
    await m.write("someone else's", { userId: "bob" });

    const listed: string[] = [];
    for await (const fact of m.list(ALICE)) listed.push(fact.content);
    await m.delete(ids[1] as MemoryId);

    expect(listed).toEqual(["first", "second", "third"]);
    expect(await m.get(ids[1] as MemoryId)).toBeNull();
    expect((await m.get(ids[0] as MemoryId))?.content).toBe("first");
  });

  it("lists past one page and stops at the limit", async () => {
    const m = memory("pages");
    await m.importFacts(
      Array.from({ length: 230 }, (_, i) => ({ sourceId: `f${i}`, text: `fact number ${i}` })),
      ALICE,
    );

    const all: string[] = [];
    for await (const fact of m.list(ALICE)) all.push(fact.content);
    const capped: string[] = [];
    for await (const fact of m.list(ALICE, { limit: 150 })) capped.push(fact.content);

    expect(all).toHaveLength(230);
    expect(all[229]).toBe("fact number 229");
    expect(capped).toHaveLength(150);
  });

  it("keeps the context metadata on the fact", async () => {
    const m = memory("meta");
    const id = await m.write("tagged", { userId: "alice", metadata: { zeta: 1, alpha: "x" } });

    expect((await m.get(id))?.metadata).toEqual({ zeta: 1, alpha: "x" });
  });

  it("rejects a delete of an id that does not exist with not_found", async () => {
    const m = memory("missing");
    const id = await m.write("short-lived", ALICE);
    await m.delete(id);

    await expect(m.delete(id)).rejects.toMatchObject({ code: "not_found", adapterId: "postgres" });
  });

  it("rejects an id minted by another adapter with invalid_input", async () => {
    const m = memory("foreign");

    await expect(m.delete("mem0:abc" as MemoryId)).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("rejects an empty fact with invalid_input before touching the database", async () => {
    const m = new PostgresMemory({ connectionString: UNREACHABLE_URL });

    await expect(m.write("   ", ALICE)).rejects.toMatchObject({
      code: "invalid_input",
      message: "postgres memory refuses an empty fact",
    });
  });

  it("serves an agent's memory.write and memory.recall when registered as a plugin", async () => {
    const schemaName = freshSchemaName("plugin");
    const agent = await Agent.create({
      apiKey: "loopzero_test_pg_memory",
      model: { id: "claude-sonnet-4-6" },
      plugins: [postgresMemory({ connectionString: PG_URL, schemaName })],
    });
    try {
      await agent.memory?.write("the wifi password is on the fridge", { userId: "alice" });
      const hits = (await agent.memory?.recall("wifi", { userId: "alice" })) ?? [];

      expect(hits.map((h) => h.content)).toEqual(["the wifi password is on the fridge"]);
    } finally {
      await agent.memory?.adapter()?.shutdown?.();
      await agent.dispose();
    }
  });

  it("refuses a memory schema written by a newer release", async () => {
    const schemaName = freshSchemaName("mem_newer");
    const first = new PostgresMemory({ connectionString: PG_URL, schemaName });
    await first.initialize();
    await first.dispose();
    await adminQuery(
      `INSERT INTO "${schemaName}".memory_schema_migrations (version, name) VALUES (9, 'future')`,
    );
    const m = new PostgresMemory({ connectionString: PG_URL, schemaName });
    open.push(m);

    const failure = await m.recall("x", ALICE).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(MemoryAdapterError);
    expect((failure as MemoryAdapterError).cause).toBeInstanceOf(PostgresSchemaTooNewError);
    expect((failure as MemoryAdapterError).cause).toMatchObject({
      family: "memory",
      foundVersion: 9,
    });
  });
});

describe("PostgresMemory without a server", () => {
  it("rejects a recall with a retryable network MemoryAdapterError", async () => {
    const m = new PostgresMemory({ connectionString: UNREACHABLE_URL });

    const failure = await m.recall("anything", ALICE).catch((e: unknown) => e);
    await m.dispose();

    expect(failure).toBeInstanceOf(MemoryAdapterError);
    expect(failure).toMatchObject({ code: "network", adapterId: "postgres", isRetryable: true });
  });
});
