/**
 * `PostgresTaskStore` against the SDK's `TaskStore` contract. The contract cases run on the SDK's
 * `InMemoryTaskStore` too, so a behaviour the two engines disagree on fails here; ordering is the
 * one declared difference (`list` is newest first here, insertion order in memory).
 */
import { InvalidTaskIdError, Task, type TaskHandle, type TaskStore } from "loopzero-sdk";
import { InMemoryTaskStore } from "loopzero-sdk/task-store";
import { afterAll, describe, expect, it } from "vitest";

import { PostgresTaskStore } from "../src/index.js";
import { dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

const stores: PostgresTaskStore[] = [];
afterAll(async () => {
  for (const s of stores.splice(0)) await s.dispose();
  await dropCreatedSchemas();
});

function handle(id: string, overrides: Partial<TaskHandle> = {}): TaskHandle {
  return { id, kind: "custom", state: "queued", submittedAt: 1_000, ...overrides };
}

function contractCases(open: () => TaskStore): void {
  it("hands back an inserted handle, and replaces it on a second insert", async () => {
    const store = open();
    await store.insert(handle("t-1", { meta: { b: 1, a: [true] } }));
    await store.insert(handle("t-1", { state: "running", startedAt: 1_010 }));

    expect(await store.get("t-1")).toEqual(handle("t-1", { state: "running", startedAt: 1_010 }));
  });

  it("applies update to the current handle and reports a missing id as undefined", async () => {
    const store = open();
    await store.insert(handle("t-2"));

    const next = await store.update("t-2", (h) => ({
      ...h,
      state: "finished",
      finishedAt: 2_000,
      result: { ok: 1 },
    }));

    expect(next).toEqual(
      handle("t-2", { state: "finished", finishedAt: 2_000, result: { ok: 1 } }),
    );
    expect(await store.get("t-2")).toEqual(next);
    expect(await store.update("t-missing", (h) => h)).toBeUndefined();
  });

  it("filters list by state, kind and submission time", async () => {
    const store = open();
    await store.insert(handle("a-1", { submittedAt: 1 }));
    await store.insert(handle("a-2", { submittedAt: 2, state: "running" }));
    await store.insert(handle("a-3", { submittedAt: 3, kind: "cron" }));

    const queuedOrRunning = await store.list({ state: ["queued", "running"], kind: "custom" });
    const window = await store.list({ submittedAfter: 1, submittedBefore: 3 });

    expect(queuedOrRunning.map((h) => h.id).sort()).toEqual(["a-1", "a-2"]);
    expect(window.map((h) => h.id)).toEqual(["a-2"]);
  });

  it("deletes a handle once, reporting the second delete as false", async () => {
    const store = open();
    await store.insert(handle("d-1"));

    expect(await store.delete("d-1")).toBe(true);
    expect(await store.delete("d-1")).toBe(false);
    expect(await store.get("d-1")).toBeUndefined();
  });

  it("evicts only terminal handles that ended before the cutoff", async () => {
    const store = open();
    await store.insert(handle("e-old", { state: "finished", finishedAt: 100 }));
    await store.insert(handle("e-new", { state: "error", erroredAt: 900 }));
    await store.insert(handle("e-live", { state: "running" }));

    expect(await store.evictTerminalOlderThan(500)).toBe(1);
    expect(await store.get("e-old")).toBeUndefined();
    expect((await store.get("e-new"))?.state).toBe("error");
    expect((await store.get("e-live"))?.state).toBe("running");
  });

  it("rejects an id outside the task-id grammar with InvalidTaskIdError", async () => {
    const store = open();

    await expect(store.get("../etc")).rejects.toBeInstanceOf(InvalidTaskIdError);
    await expect(store.insert(handle("Upper"))).rejects.toBeInstanceOf(InvalidTaskIdError);
  });
}

describe("InMemoryTaskStore contract cases", () => {
  contractCases(() => new InMemoryTaskStore());
});

function postgresStore(schemaName = freshSchemaName("tasks")): PostgresTaskStore {
  const store = new PostgresTaskStore({ connectionString: PG_URL, schemaName });
  stores.push(store);
  return store;
}

describe.skipIf(NO_PG)("PostgresTaskStore contract cases", () => {
  contractCases(() => postgresStore());

  it("lists newest first, so the oldest of a page is the next page's cursor", async () => {
    const store = postgresStore();
    for (let i = 1; i <= 5; i++) await store.insert(handle(`p-${i}`, { submittedAt: i }));

    const first = await store.list({ limit: 2 });
    const second = await store.list({ limit: 2, submittedBefore: first.at(-1)?.submittedAt });

    expect(first.map((h) => h.id)).toEqual(["p-5", "p-4"]);
    expect(second.map((h) => h.id)).toEqual(["p-3", "p-2"]);
  });

  it("loses no write when two stores update the same task at once", async () => {
    const schemaName = freshSchemaName("tasks_race");
    const a = postgresStore(schemaName);
    const b = postgresStore(schemaName);
    await a.insert(handle("race", { meta: { hits: 0 } }));
    const bump = (h: TaskHandle): TaskHandle => ({
      ...h,
      meta: { hits: Number(h.meta?.hits) + 1 },
    });

    await Promise.all(
      Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? a : b).update("race", bump)),
    );

    expect((await a.get("race"))?.meta).toEqual({ hits: 20 });
  });

  it("is shared by two stores, as two processes' registries would share it", async () => {
    const schemaName = freshSchemaName("tasks_shared");
    await postgresStore(schemaName).insert(handle("shared-1"));

    expect((await postgresStore(schemaName).get("shared-1"))?.id).toBe("shared-1");
  });

  it("backs Task.submit when passed as a custom task store", async () => {
    const store = postgresStore();
    Task.configure({ customStore: store });

    const submitted = await Task.submit("custom", async () => "stored in postgres");
    const deadline = Date.now() + 5_000;
    let row = await store.get(submitted.id);
    while (row?.state !== "finished" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
      row = await store.get(submitted.id);
    }

    expect(row).toMatchObject({
      id: submitted.id,
      state: "finished",
      result: "stored in postgres",
    });
  });
});
