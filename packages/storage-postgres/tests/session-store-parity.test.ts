/**
 * The PostgreSQL store against the SDK's SessionStore contract, and against the SQLite store it
 * replaces: the same conformance cases the SDK runs on `SqliteSessionStore`, then the same
 * exact-roundtrip cases on both stores, so any difference between the two engines fails here.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { SessionRecord, SessionStore } from "loopzero-sdk";
import { SqliteSessionStore } from "loopzero-sdk/persistence";
import {
  type SessionStoreConformanceCase,
  type SessionStoreFactory,
  sessionStoreConformanceCases,
} from "loopzero-sdk/testing";
import { afterAll, describe, expect, it } from "vitest";

import { PostgresSessionStore, PostgresStorageError } from "../src/index.js";
import {
  dropCreatedSchemas,
  freshSchemaName,
  NO_PG,
  PG_URL,
  UNREACHABLE_URL,
} from "./_postgres.js";

const dirs: string[] = [];
afterAll(async () => {
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  await dropCreatedSchemas();
});

function runAll(label: string, cases: readonly SessionStoreConformanceCase[]): void {
  describe(label, () => {
    for (const c of cases) {
      if (c.skipReason !== undefined) it.skip(`${c.name} (${c.skipReason})`, () => undefined);
      else it(c.name, () => c.run());
    }
  });
}

function postgresFactory(): SessionStoreFactory {
  const schemaName = freshSchemaName("conformance");
  return {
    sharesBackend: true,
    create: async () => new PostgresSessionStore({ connectionString: PG_URL, schemaName }),
    createUnreachable: async () =>
      new PostgresSessionStore({ connectionString: UNREACHABLE_URL, schemaName }),
  };
}

describe.skipIf(NO_PG)("PostgresSessionStore against a real PostgreSQL", () => {
  runAll("SessionStore conformance", sessionStoreConformanceCases(postgresFactory()));
});

/** Opens one store of an engine; every call over one engine shares one backend. */
interface Engine {
  readonly label: string;
  open(): Promise<SessionStore>;
}

async function sqliteEngine(): Promise<Engine> {
  const dir = await mkdtemp(join(tmpdir(), "loopzero-pg-parity-"));
  dirs.push(dir);
  const filePath = join(dir, "sessions.db");
  return { label: "SqliteSessionStore", open: async () => new SqliteSessionStore({ filePath }) };
}

function postgresEngine(): Engine {
  const schemaName = freshSchemaName("parity");
  return {
    label: "PostgresSessionStore",
    open: async () => new PostgresSessionStore({ connectionString: PG_URL, schemaName }),
  };
}

function userRecord(uuid: string, parentUuid: string | null, text: string): SessionRecord {
  return {
    type: "user",
    uuid,
    parentUuid,
    sessionId: "parity-session",
    timestamp: "2026-12-01T00:00:00.000Z",
    message: { role: "user", content: [{ type: "text", text }] },
  };
}

async function withStore<T>(engine: Engine, body: (s: SessionStore) => Promise<T>): Promise<T> {
  const store = await engine.open();
  try {
    return await body(store);
  } finally {
    await store.dispose?.();
  }
}

function parityCases(makeEngine: () => Promise<Engine>, exactRoundtripTimeout?: number): void {
  it(
    "hands back the record text byte for byte: key order, NUL, unicode and large numbers",
    async () => {
      const engine = await makeEngine();
      const odd = {
        zeta: 1,
        alpha: 'tab\tnul\u0000quote"backslash\\',
        emoji: "naïve 🚀  ",
        big: 9007199254740991,
        nested: { b: [1, { a: null }], a: true },
        ...userRecord("odd-0", null, "x"),
      } as unknown as SessionRecord;
      await withStore(engine, (s) => s.appendRecords("agent-exact", [odd]));
      const back = await withStore(engine, (s) => s.readRecords("agent-exact"));
      expect(back.map((r) => JSON.stringify(r))).toEqual([JSON.stringify(odd)]);
    },
    exactRoundtripTimeout,
  );

  it("keeps 500 records of one batch in append order", async () => {
    const engine = await makeEngine();
    const batch = Array.from({ length: 500 }, (_, i) =>
      userRecord(`big-${i}`, i === 0 ? null : `big-${i - 1}`, `message ${i}`),
    );
    await withStore(engine, (s) => s.appendRecords("agent-big", batch));
    const back = await withStore(engine, (s) => s.readRecords("agent-big"));
    expect(back.map((r) => r.uuid)).toEqual(batch.map((r) => r.uuid));
  });

  it("keeps every batch contiguous when two stores append to one agent at once", async () => {
    const engine = await makeEngine();
    const batches = Array.from({ length: 8 }, (_, b) =>
      Array.from({ length: 25 }, (_, i) => userRecord(`c${b}-${i}`, null, `b${b} m${i}`)),
    );
    const stores = await Promise.all(batches.map(() => engine.open()));
    try {
      await Promise.all(batches.map((batch, b) => stores[b]?.appendRecords("agent-race", batch)));
    } finally {
      for (const s of stores) await s.dispose?.();
    }
    const back = await withStore(engine, (s) => s.readRecords("agent-race"));
    expect(back).toHaveLength(200);
    for (let at = 0; at < back.length; at += 25) {
      const prefix = back[at]?.uuid.split("-")[0];
      const run = back.slice(at, at + 25).map((r) => r.uuid);
      expect(run).toEqual(Array.from({ length: 25 }, (_, i) => `${prefix}-${i}`));
    }
  });

  it("treats an empty append as a no-op that leaves no trace", async () => {
    const engine = await makeEngine();
    await withStore(engine, (s) => s.appendRecords("agent-empty", []));
    expect(await withStore(engine, (s) => s.readRecords("agent-empty"))).toEqual([]);
  });

  it("is usable again after dispose", async () => {
    const engine = await makeEngine();
    const store = await engine.open();
    await store.appendRecords("agent-reuse", [userRecord("r-0", null, "before")]);
    await store.dispose?.();
    await store.appendRecords("agent-reuse", [userRecord("r-1", "r-0", "after")]);
    expect((await store.readRecords("agent-reuse")).map((r) => r.uuid)).toEqual(["r-0", "r-1"]);
    await store.dispose?.();
  });
}

describe("SqliteSessionStore exact-roundtrip cases", () => {
  parityCases(sqliteEngine);
});

describe.skipIf(NO_PG)("PostgresSessionStore exact-roundtrip cases", () => {
  parityCases(async () => postgresEngine(), 15_000);
});

describe("PostgresSessionStore without a server", () => {
  it("rejects a read with a retryable PostgresStorageError instead of returning []", async () => {
    const store = new PostgresSessionStore({ connectionString: UNREACHABLE_URL });
    const failure = await store.readRecords("agent-down").then(
      () => undefined,
      (err: unknown) => err,
    );
    await store.dispose();
    expect(failure).toBeInstanceOf(PostgresStorageError);
    expect(failure).toMatchObject({
      operation: "migrate",
      schemaName: "loopzero",
      code: "postgres_storage_failed",
      isRetryable: true,
    });
  });

  it("rejects an append with PostgresStorageError naming the operation", async () => {
    const store = new PostgresSessionStore({ connectionString: UNREACHABLE_URL });
    await expect(
      store.appendRecords("agent-down", [userRecord("d-0", null, "lost?")]),
    ).rejects.toBeInstanceOf(PostgresStorageError);
    await store.dispose();
  });
});
