/**
 * The memory a dream reads and rewrites, kept in an agent's LoopMem scope: `list`, `add` and
 * `remove` as `loopzero-agents/dreaming` calls them.
 */
import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { type FetchLike, LoopMemAdapter } from "../src/adapter.js";
import { loopmemDreamingMemory } from "../src/index.js";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function adapterAnswering(answer: (url: string, body?: unknown) => Response) {
  const calls: Array<{ url: string; body?: unknown }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    calls.push({ url, ...(body === undefined ? {} : { body }) });
    return answer(url, body);
  };
  return { adapter: new LoopMemAdapter({ baseUrl: "http://mem", fetch: fetchImpl }), calls };
}

describe("loopmemDreamingMemory", () => {
  it("lists the current notes of its category in the agent scope", async () => {
    const { adapter, calls } = adapterAnswering(() =>
      json({ items: [{ id: "n1", text: "The owner lives in Porto.", tInvalid: null }] }),
    );
    const memory = loopmemDreamingMemory(adapter, { agentId: "compass" });

    expect(await memory.list()).toEqual([{ id: "n1", text: "The owner lives in Porto." }]);
    expect(calls[0]?.url).toBe(
      "http://mem/v1/scopes/agent/compass/memories?limit=100&category=notes",
    );
  });

  it("adds a note as it is, in its category, and resolves its id", async () => {
    const { adapter, calls } = adapterAnswering(() => json({ items: [{ id: "n2", text: "x" }] }));
    const memory = loopmemDreamingMemory(adapter, { agentId: "compass", category: "owner" });

    expect(await memory.add("The owner lives in Porto.")).toBe("n2");
    expect(calls[0]?.body).toEqual({
      agentId: "compass",
      text: "The owner lives in Porto.",
      infer: false,
      category: "owner",
    });
  });

  it("answers false for a note that is already gone", async () => {
    const { adapter } = adapterAnswering(() => json({ code: "NOT_FOUND" }, 404));
    const memory = loopmemDreamingMemory(adapter, { agentId: "compass" });
    expect(await memory.remove("gone")).toBe(false);
  });
});

const URL_ = (process.env.LOOPMEM_LIVE_URL ?? "").trim();

describe.skipIf(URL_ === "")("loopmemDreamingMemory on a real LoopMem server", () => {
  it("a replaced note stops being current and the newer one stays", async () => {
    const adapter = new LoopMemAdapter({
      baseUrl: URL_,
      ...(process.env.LOOPMEM_LIVE_API_KEY === undefined
        ? {}
        : { apiKey: process.env.LOOPMEM_LIVE_API_KEY }),
    });
    const memory = loopmemDreamingMemory(adapter, {
      agentId: `bot-${randomBytes(4).toString("hex")}`,
    });
    const older = await memory.add("The owner lives in Lisbon.");
    await memory.add("The owner lives in Porto.");

    expect(await memory.remove(older)).toBe(true);

    expect((await memory.list()).map((n) => n.text)).toEqual(["The owner lives in Porto."]);
  }, 60_000);
});
