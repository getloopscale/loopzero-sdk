/**
 * `ClickHouseSessionStore` against a ClickHouse server. The cases run when
 * `LOOPZERO_CLICKHOUSE_CONTRACT_URL` names one (CI starts ClickHouse in a container) and skip
 * otherwise. `LOOPZERO_CONTRACT_REQUIRED=1` turns the skip into a failure.
 */
import { sessionStoreConformanceCases } from "loopzero-sdk/testing";
import { describe, expect, it } from "vitest";

import { ClickHouseSessionStore, ClickHouseStorageError } from "../src/index.js";

const URL = (process.env.LOOPZERO_CLICKHOUSE_CONTRACT_URL ?? "").trim();
if (URL === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error("LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_CLICKHOUSE_CONTRACT_URL is not set");
}
const clientConfig = { url: URL, username: "default", password: "contract" };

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

describe.skipIf(URL === "")("ClickHouseSessionStore against a ClickHouse server", () => {
  describe("the session store conformance suite", () => {
    const factory = {
      create: async () => new ClickHouseSessionStore({ clientConfig }),
      createUnreachable: async () =>
        new ClickHouseSessionStore({ clientConfig: { url: "http://127.0.0.1:1" } }),
      sharesBackend: true,
    };
    for (const c of sessionStoreConformanceCases(factory)) {
      if (c.skipReason === undefined) it(c.name, c.run);
      else it.skip(`${c.name} (${c.skipReason})`, c.run);
    }
  });

  it("rejects a read of an unreachable server with ClickHouseStorageError", async () => {
    const store = new ClickHouseSessionStore({ clientConfig: { url: "http://127.0.0.1:1" } });
    const read = store.readRecords("agent");

    await expect(read).rejects.toBeInstanceOf(ClickHouseStorageError);
    await expect(read).rejects.toMatchObject({ operation: "readRecords", isRetryable: true });
    await store.dispose();
  });

  it("reads back many appends in the order they were made", async () => {
    const store = new ClickHouseSessionStore({ clientConfig });
    const agentId = `order-${Date.now().toString(36)}`;
    for (let i = 0; i < 30; i++) await store.appendRecords(agentId, [record(`r-${i}`, "ação 🚀")]);

    const uuids = (await store.readRecords(agentId)).map((r) => (r as { uuid: string }).uuid);

    expect(uuids).toEqual(Array.from({ length: 30 }, (_, i) => `r-${i}`));
    await store.dispose();
  });

  it("has no lease and no fork, which the contract leaves optional", () => {
    const store = new ClickHouseSessionStore({ clientConfig });
    expect("acquire" in store).toBe(false);
    expect("forkRecords" in store).toBe(false);
  });
});

describe("ClickHouseSessionStore options", () => {
  it("refuses a table prefix that is not an identifier", () => {
    expect(() => new ClickHouseSessionStore({ tablePrefix: "a`b" })).toThrow(
      /letters, digits and _/,
    );
  });
});
