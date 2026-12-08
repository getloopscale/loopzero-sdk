/**
 * The agent and session scopes, categories, listing and `reflect`: the shapes a LoopMem 0.61.0
 * server gave on 2026-12-08 (`remember` with `agentId` and `category`, `GET
 * /v1/scopes/agent/<id>/memories`). `fetch` is the only thing replaced.
 */
import { describe, expect, it } from "vitest";

import { type FetchLike, LoopMemAdapter } from "../src/adapter.js";

const INSTRUCTION = {
  id: "55ffbe42-f2f0-423b-ae21-f9a35fdc3255",
  text: "Always answer in Portuguese.",
  scope: { kind: "agent", agentId: "compass" },
  createdAt: "2026-12-08T22:26:55.183Z",
  updatedAt: "2026-12-08T22:26:55.183Z",
  metadata: { source: "owner", category: "instructions", agent_id: "compass" },
  tValid: "2026-12-08T22:26:55.183Z",
  tInvalid: null,
  category: "instructions",
};

interface Call {
  readonly method: string;
  readonly url: string;
  readonly body?: Record<string, unknown>;
}

function server(
  answer: (call: Call) => Response,
  opts: { scope?: "user" | "agent" | "session" } = {},
) {
  const calls: Call[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const call: Call = {
      method: init.method ?? "GET",
      url,
      ...(typeof init.body === "string"
        ? { body: JSON.parse(init.body) as Record<string, unknown> }
        : {}),
    };
    calls.push(call);
    return answer(call);
  };
  const adapter = new LoopMemAdapter({
    baseUrl: "http://mem.example.org",
    apiKey: "secret-key",
    fetch: fetchImpl,
    ...opts,
  });
  return { adapter, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("LoopMemAdapter.remember", () => {
  it("stores a note in the agent scope with its category, metadata and expiry", async () => {
    const { adapter, calls } = server(() => json({ items: [INSTRUCTION] }));

    const stored = await adapter.remember({ agentId: "compass" }, "Always answer in Portuguese.", {
      category: "instructions",
      metadata: { source: "owner" },
      expiresAt: new Date("2027-01-01T00:00:00.000Z"),
      idempotencyKey: "instr-1",
    });

    expect(calls).toEqual([
      {
        method: "POST",
        url: "http://mem.example.org/v1/remember",
        body: {
          agentId: "compass",
          text: "Always answer in Portuguese.",
          infer: false,
          category: "instructions",
          metadata: { source: "owner" },
          expiresAt: "2027-01-01T00:00:00.000Z",
          idempotencyKey: "instr-1",
        },
      },
    ]);
    expect(stored).toEqual([
      {
        id: INSTRUCTION.id,
        text: "Always answer in Portuguese.",
        category: "instructions",
        metadata: {
          source: "owner",
          category: "instructions",
          agent_id: "compass",
        },
        createdAt: "2026-12-08T22:26:55.183Z",
        validUntil: undefined,
      },
    ]);
  });

  it("sends the text through extraction when infer is true", async () => {
    const { adapter, calls } = server(() => json({ items: [] }));
    await adapter.remember({ sessionId: "run-1" }, "user: I moved to Recife", {
      infer: true,
    });
    expect(calls[0]?.body).toEqual({
      sessionId: "run-1",
      text: "user: I moved to Recife",
      infer: true,
    });
  });
});

describe("LoopMemAdapter.listScope", () => {
  it("lists the current notes of one category in the agent scope", async () => {
    const replaced = {
      ...INSTRUCTION,
      id: "old",
      tInvalid: "2026-12-08T23:00:00.000Z",
    };
    const { adapter, calls } = server(() => json({ items: [INSTRUCTION, replaced] }));

    const notes = await adapter.listScope({ agentId: "compass" }, { category: "instructions" });

    expect(calls).toEqual([
      {
        method: "GET",
        url: "http://mem.example.org/v1/scopes/agent/compass/memories?limit=100&category=instructions",
      },
    ]);
    expect(notes.map((n) => n.id)).toEqual([INSTRUCTION.id]);
  });

  it("keeps the notes that stopped being valid when asked", async () => {
    const replaced = {
      ...INSTRUCTION,
      id: "old",
      tInvalid: "2026-12-08T23:00:00.000Z",
    };
    const { adapter } = server(() => json({ items: [INSTRUCTION, replaced] }));

    const notes = await adapter.listScope({ agentId: "compass" }, { includeInvalid: true });

    expect(notes.map((n) => [n.id, n.validUntil])).toEqual([
      [INSTRUCTION.id, undefined],
      ["old", "2026-12-08T23:00:00.000Z"],
    ]);
  });

  it("follows the cursor until the limit is reached", async () => {
    const page = (id: string) => ({ ...INSTRUCTION, id });
    const { adapter, calls } = server((call) =>
      call.url.includes("cursor=")
        ? json({ items: [page("c")] })
        : json({ items: [page("a"), page("b")], nextCursor: "next+1" }),
    );

    const notes = await adapter.listScope({ sessionId: "run 1" }, { limit: 3 });

    expect(notes.map((n) => n.id)).toEqual(["a", "b", "c"]);
    expect(calls.map((c) => c.url)).toEqual([
      "http://mem.example.org/v1/scopes/session/run%201/memories?limit=3",
      "http://mem.example.org/v1/scopes/session/run%201/memories?limit=1&cursor=next%2B1",
    ]);
  });
});

describe("LoopMemAdapter.reflect", () => {
  it("asks the server to consolidate the agent scope", async () => {
    const { adapter, calls } = server(() => json({ jobId: "j-1", status: "queued" }, 202));

    const answer = await adapter.reflect({ agentId: "compass" });

    expect(calls).toEqual([
      {
        method: "POST",
        url: "http://mem.example.org/v1/reflect",
        body: { agentId: "compass" },
      },
    ]);
    expect(answer).toEqual({ jobId: "j-1", status: "queued" });
  });
});

describe("the scope write and recall use", () => {
  it("is the agent of the context when the adapter is built for the agent scope", async () => {
    const { adapter, calls } = server(() => json({ items: [INSTRUCTION] }), {
      scope: "agent",
    });

    await adapter.write("A note.", { userId: "owner", agentId: "compass" });
    await adapter.recall("notes", { userId: "owner", agentId: "compass" }, 3);

    expect(calls.map((c) => c.body)).toEqual([
      { agentId: "compass", text: "A note.", infer: false },
      { agentId: "compass", query: "notes", topK: 3 },
    ]);
  });

  it("refuses a context without the id its scope needs", async () => {
    const { adapter } = server(() => json({}), { scope: "session" });
    await expect(adapter.write("A note.", { userId: "owner" })).rejects.toMatchObject({
      code: "invalid_input",
    });
  });
});
