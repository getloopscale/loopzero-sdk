/**
 * A resume whose history read fails must not mark the session as loaded. Otherwise the next resume
 * of the same agent in the same process skips the read, the model answers without the history, and
 * the turn is appended to the stored session on top of a conversation the model never saw (#220).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Agent } from "../src/agent.js";
import { startScriptedModelServer } from "../src/testing/index.js";
import type { SessionRecord } from "../src/types/session-record.js";
import type { SessionStore } from "../src/types/session-store.js";
import { createTempWorkspace, type TempWorkspace } from "./helpers/temp-workspace.js";

let workspace: TempWorkspace;
const cleanups: Array<() => Promise<void>> = [];

beforeEach(async () => {
  workspace = await createTempWorkspace();
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await workspace.cleanup();
});

class StoreDownError extends Error {
  override readonly name = "StoreDownError";
}

/**
 * A store with only the two required methods, as a store shared between hosts may be. Once armed,
 * it fails its second read: resuming an agent this process never loaded reads once to check that
 * the session exists, then again to load the history, and only the history read fails.
 */
class FlakyReadStore implements SessionStore {
  private readonly records = new Map<string, SessionRecord[]>();
  private readsSinceArmed: number | undefined;

  failTheHistoryRead(): void {
    this.readsSinceArmed = 0;
  }

  async readRecords(agentId: string): Promise<SessionRecord[]> {
    if (this.readsSinceArmed !== undefined && ++this.readsSinceArmed === 2) {
      this.readsSinceArmed = undefined;
      throw new StoreDownError("store unreachable");
    }
    return [...(this.records.get(agentId) ?? [])];
  }

  async appendRecords(agentId: string, records: readonly SessionRecord[]): Promise<void> {
    this.records.set(agentId, [...(this.records.get(agentId) ?? []), ...records]);
  }
}

describe("Agent.resume after a failed history read", () => {
  it("reads the history again on the next resume", async () => {
    const server = await startScriptedModelServer({
      steps: [{ text: "noted" }, { text: "4417" }],
    });
    cleanups.push(() => server.close());
    const store = new FlakyReadStore();
    const options = {
      apiKey: "local",
      model: server.model,
      memory: { enabled: false },
      local: { cwd: workspace.cwd, registry: false, sessionStore: store },
    } as const;
    const writer = await Agent.create({ ...options, agentId: "written-here" });
    await (await writer.send("My order number is 4417.")).wait();
    await writer.dispose();
    // The same history under an id this process never loaded, as a second host would see it.
    await store.appendRecords("order-chat", await store.readRecords("written-here"));

    store.failTheHistoryRead();
    await expect(Agent.resume("order-chat", options)).rejects.toThrow(StoreDownError);
    const reader = await Agent.resume("order-chat", options);
    cleanups.push(() => reader.dispose());
    await (await reader.send("What is my order number?")).wait();

    const sent = JSON.stringify(server.requests.at(-1)?.body);
    expect(sent).toContain("My order number is 4417.");
  });
});
