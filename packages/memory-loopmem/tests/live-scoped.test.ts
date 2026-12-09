/**
 * The agent scope against a running LoopMem server (`LOOPMEM_LIVE_URL`, and
 * `LOOPMEM_LIVE_API_KEY` when it has a key). Notes are written with `infer: false`, so the server
 * needs no working language model for these.
 */
import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { LoopMemAdapter } from "../src/adapter.js";

const URL_ = (process.env.LOOPMEM_LIVE_URL ?? "").trim();

function connect(): LoopMemAdapter {
  return new LoopMemAdapter({
    baseUrl: URL_,
    ...(process.env.LOOPMEM_LIVE_API_KEY === undefined
      ? {}
      : { apiKey: process.env.LOOPMEM_LIVE_API_KEY }),
  });
}

describe.skipIf(URL_ === "")("the agent scope on a real LoopMem server", () => {
  it("a note one run stored for an agent is listed by the next run of that agent, not another's", async () => {
    const agentId = `bot-${randomBytes(4).toString("hex")}`;
    const otherAgentId = `bot-${randomBytes(4).toString("hex")}`;
    const marker = `Answer in Portuguese, ${randomBytes(3).toString("hex")}.`;
    await connect().remember({ agentId }, marker, { category: "instructions" });

    const nextRun = connect();

    const mine = await nextRun.listScope({ agentId }, { category: "instructions" });
    expect(mine.map((n) => n.text)).toEqual([marker]);
    const theirs = await nextRun.listScope({ agentId: otherAgentId }, { category: "instructions" });
    expect(theirs).toEqual([]);
    const otherCategory = await nextRun.listScope({ agentId }, { category: "reported" });
    expect(otherCategory).toEqual([]);
  }, 60_000);

  it("a forgotten note is no longer listed", async () => {
    const agentId = `bot-${randomBytes(4).toString("hex")}`;
    const adapter = connect();
    const [note] = await adapter.remember({ agentId }, "Report on Mondays.", {
      category: "index",
    });
    if (note === undefined) throw new Error("the server stored nothing");

    await adapter.forget(note.id);

    expect(await adapter.listScope({ agentId })).toEqual([]);
  }, 60_000);
});
