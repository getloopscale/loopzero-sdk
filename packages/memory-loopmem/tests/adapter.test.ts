/**
 * The adapter against the response shapes a LoopMem server gave on 2026-11-30 (clone at cc36e382,
 * `remember`, `recall` and `forget` over HTTP). `fetch` is the only thing replaced.
 */
import { MemoryAdapterError, type MemoryContext, mkMemoryId } from "loopzero-sdk";
import { describe, expect, it } from "vitest";

import { type FetchLike, LoopMemAdapter, NOTHING_STORED } from "../src/adapter.js";
import { loopmemMemory } from "../src/index.js";

const ctx: MemoryContext = { userId: "owner", sessionId: "s-1" };

/** One item of a recorded `/v1/remember` answer, cut to the fields the server always sends. */
const STORED = {
  id: "a515faac-abb3-4551-b8ad-c4b5d3245286",
  text: "user's home city is called Vakodemi-4821",
  hash: "14bb9c4f79c11938a375ac6bcfe90f3d",
  scope: { kind: "user", userId: "probe-1" },
  createdAt: "2026-11-30T22:13:28.281Z",
  updatedAt: "2026-11-30T22:13:28.281Z",
  durability: "durable",
  category: "location",
  attributedTo: "system",
  confirmationCount: 1,
};

function server(answer: (path: string, body: Record<string, unknown>) => Response) {
  const calls: Array<{
    url: string;
    body: Record<string, unknown>;
    authorization: string | null;
  }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    calls.push({
      url,
      body,
      authorization: new Headers(init.headers).get("authorization"),
    });
    return answer(new URL(url).pathname, body);
  };
  const adapter = new LoopMemAdapter({
    baseUrl: "http://mem.example.org/",
    apiKey: "secret-key",
    fetch: fetchImpl,
  });
  return { adapter, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

describe("LoopMemAdapter.write", () => {
  it("stores a string as it is, under the user, and returns the stored id", async () => {
    const { adapter, calls } = server(() => json({ items: [STORED] }));
    const id = await adapter.write("  My home city is Vakodemi-4821.  ", ctx);
    expect(id).toBe(mkMemoryId("loopmem", STORED.id));
    expect(calls).toEqual([
      {
        url: "http://mem.example.org/v1/remember",
        body: {
          userId: "owner",
          text: "My home city is Vakodemi-4821.",
          infer: false,
        },
        authorization: "Bearer secret-key",
      },
    ]);
  });

  it("sends turns as one text through the server's extraction", async () => {
    const { adapter, calls } = server(() => json({ items: [STORED] }));
    await adapter.write(
      [
        { role: "user", content: "I live in Vakodemi-4821." },
        { role: "assistant", content: " " },
        { role: "assistant", content: "Noted." },
      ],
      ctx,
    );
    expect(calls[0]?.body).toEqual({
      userId: "owner",
      text: "user: I live in Vakodemi-4821.\nassistant: Noted.",
      infer: true,
    });
  });

  it("returns the nothing-stored id when the extraction kept no fact", async () => {
    const { adapter } = server(() => json({ items: [] }));
    expect(await adapter.write([{ role: "user", content: "ok" }], ctx)).toBe(
      mkMemoryId("loopmem", NOTHING_STORED),
    );
  });

  it("refuses blank content with no request", async () => {
    const { adapter, calls } = server(() => json({ items: [] }));
    await expect(adapter.write("   ", ctx)).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(calls).toEqual([]);
  });
});

describe("LoopMemAdapter.recall", () => {
  it("asks for topK and maps results to facts with score, date and category", async () => {
    const { adapter, calls } = server(() =>
      json({
        results: [{ ...STORED, score: 0.3642073073352081 }],
        recallId: "r-1",
      }),
    );
    const facts = await adapter.recall("home city", ctx, 3);
    expect(calls[0]).toMatchObject({
      url: "http://mem.example.org/v1/recall",
      body: { userId: "owner", query: "home city", topK: 3 },
    });
    expect(facts).toEqual([
      {
        id: mkMemoryId("loopmem", STORED.id),
        content: STORED.text,
        score: 0.3642073073352081,
        createdAt: STORED.createdAt,
        metadata: { category: "location", durability: "durable" },
      },
    ]);
  });

  it("keeps topK inside the server's bound of 100", async () => {
    const { adapter, calls } = server(() => json({ results: [] }));
    await adapter.recall("anything", ctx, 500);
    expect(calls[0]?.body.topK).toBe(100);
  });

  it("answers an empty list with no request for k of 0 or a blank query", async () => {
    const { adapter, calls } = server(() => json({ results: [] }));
    expect(await adapter.recall("x", ctx, 0)).toEqual([]);
    expect(await adapter.recall("  ", ctx)).toEqual([]);
    expect(calls).toEqual([]);
  });
});

describe("LoopMemAdapter.delete", () => {
  it("forgets the memory by its raw id", async () => {
    const { adapter, calls } = server(() => new Response(null, { status: 204 }));
    await adapter.delete(mkMemoryId("loopmem", STORED.id));
    expect(calls[0]).toMatchObject({
      url: "http://mem.example.org/v1/forget",
      body: { memoryId: STORED.id },
    });
  });

  it("refuses the nothing-stored id with no request", async () => {
    const { adapter, calls } = server(() => new Response(null, { status: 204 }));
    await expect(adapter.delete(mkMemoryId("loopmem", NOTHING_STORED))).rejects.toMatchObject({
      code: "invalid_input",
    });
    expect(calls).toEqual([]);
  });
});

describe("LoopMemAdapter errors", () => {
  const cases: Array<[number, unknown, string, string]> = [
    [401, {}, "auth_failed", "recall: LoopMem answered 401"],
    [
      404,
      { code: "NOT_FOUND", message: "Memory not found" },
      "not_found",
      "recall: LoopMem answered 404 (NOT_FOUND: Memory not found)",
    ],
    [
      422,
      {
        code: "INVALID_BODY",
        message: "Unrecognized key(s) in object: 'limit'",
      },
      "invalid_input",
      "recall: LoopMem answered 422 (INVALID_BODY: Unrecognized key(s) in object: 'limit')",
    ],
    [429, {}, "rate_limited", "recall: LoopMem answered 429"],
    [503, {}, "network", "recall: LoopMem answered 503"],
  ];
  it.each(
    cases,
  )("maps HTTP %i to its code and names what the server said", async (status, body, code, message) => {
    const { adapter } = server(() => json(body, status));
    const error = await adapter.recall("q", ctx).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(MemoryAdapterError);
    expect(error).toMatchObject({ code, adapterId: "loopmem", message });
  });

  it("reports a request that never got an answer as network, without the key", async () => {
    const adapter = new LoopMemAdapter({
      baseUrl: "http://mem.example.org",
      apiKey: "secret-key",
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    const error = (await adapter.recall("q", ctx).catch((cause: unknown) => cause)) as Error;
    expect(error).toMatchObject({ code: "network" });
    expect(error.message).toBe("recall: the request to LoopMem failed (TypeError)");
  });
});

describe("loopmemMemory", () => {
  it("is a memory plugin, available only with a base URL, and sends no header without a key", async () => {
    expect(loopmemMemory({ baseUrl: "http://mem.example.org" }).kind).toBe("memory");
    expect(new LoopMemAdapter({ baseUrl: "" }).isAvailable()).toBe(false);
    let authorization: string | null = "unset";
    const adapter = new LoopMemAdapter({
      baseUrl: "http://mem.example.org",
      fetch: async (_url, init) => {
        authorization = new Headers(init.headers).get("authorization");
        return json({ results: [] });
      },
    });
    await adapter.recall("q", ctx);
    expect(authorization).toBeNull();
  });
});
