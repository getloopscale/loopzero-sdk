/**
 * The adapter against a running LoopMem server. Runs when `LOOPMEM_LIVE_URL` names one (and
 * `LOOPMEM_LIVE_API_KEY` its key, when it has one); skips otherwise.
 */
import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import { LoopMemAdapter } from "../src/adapter.js";

const URL_ = (process.env.LOOPMEM_LIVE_URL ?? "").trim();

describe.skipIf(URL_ === "")("LoopMemAdapter against a real server", () => {
  const adapter = new LoopMemAdapter({
    baseUrl: URL_,
    ...(process.env.LOOPMEM_LIVE_API_KEY === undefined
      ? {}
      : { apiKey: process.env.LOOPMEM_LIVE_API_KEY }),
  });
  const ctx = { userId: `live-${randomBytes(6).toString("hex")}` };
  const other = { userId: `live-${randomBytes(6).toString("hex")}` };

  it("a stored fact is recalled by its user, not by another, and is gone once forgotten", async () => {
    const marker = `Zuvanopi-${randomBytes(3).toString("hex")}`;
    const id = await adapter.write(`The owner's boat is named ${marker}.`, ctx);

    const mine = await adapter.recall("what is the boat named?", ctx, 5);
    expect(mine.map((fact) => fact.id)).toContain(id);
    expect(mine.find((fact) => fact.id === id)?.content).toContain(marker);

    const theirs = await adapter.recall("what is the boat named?", other, 5);
    expect(theirs.some((fact) => fact.content.includes(marker))).toBe(false);

    await adapter.delete(id);
    const after = await adapter.recall("what is the boat named?", ctx, 5);
    expect(after.some((fact) => fact.id === id)).toBe(false);
  }, 120_000);

  it("a wrong key is refused as auth_failed", async () => {
    const wrong = new LoopMemAdapter({ baseUrl: URL_, apiKey: "not-the-key" });
    await expect(wrong.recall("anything", ctx)).rejects.toMatchObject({
      code: "auth_failed",
    });
  }, 30_000);
});
