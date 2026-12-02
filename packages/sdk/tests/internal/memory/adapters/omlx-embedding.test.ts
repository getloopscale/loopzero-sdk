/**
 * The oMLX embedding adapter, observed on the wire against a stubbed `fetch`.
 *
 * oMLX runs only on Apple Silicon and was not available to the machine that wrote this (x86_64
 * Linux), so the request shape is checked against the contract oMLX documents (README, read
 * 2026-12-02): `POST /v1/embeddings` with `{ model, input }` on `http://localhost:8000`, Bearer auth
 * when the server was started with `--api-key`.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConfigurationError } from "../../../../src/errors.js";
import { MEMORY_EMBEDDING_ADAPTERS } from "../../../../src/internal/memory/adapters/catalog.js";
import {
  DEFAULT_OMLX_EMBEDDING_MODEL,
  omlxMemoryEmbeddingProviderAdapter,
} from "../../../../src/internal/memory/adapters/omlx-embedding.js";
import { LruEmbeddingCache } from "../../../../src/internal/memory/embedding-cache.js";

const TRACKED_ENV = ["OMLX_HOST", "OMLX_API_KEY"];
const ORIG_ENV: Record<string, string | undefined> = {};

interface Captured {
  url: string;
  authorization: string | undefined;
  body: { model?: string; input?: unknown };
}

/** A fetch answering with one vector of `size` per input, recording the request. */
function embeddingsFetch(captured: Captured[], size: number): typeof fetch {
  return (async (input: unknown, init?: RequestInit) => {
    const headers = Object.fromEntries(
      Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    const body = JSON.parse(String(init?.body ?? "{}")) as Captured["body"];
    captured.push({ url: String(input), authorization: headers.authorization, body });
    const inputs = Array.isArray(body.input) ? body.input : [body.input];
    return new Response(
      JSON.stringify({
        object: "list",
        data: inputs.map((_, index) => ({
          object: "embedding",
          index,
          embedding: new Array(size).fill(0.5),
        })),
        model: body.model,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  for (const k of TRACKED_ENV) {
    ORIG_ENV[k] = process.env[k];
    delete process.env[k];
  }
});
afterEach(() => {
  for (const [k, v] of Object.entries(ORIG_ENV)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe("omlx embedding adapter", () => {
  it("the memory catalog serves omlx embeddings", () => {
    expect(MEMORY_EMBEDDING_ADAPTERS.omlx).toBe(omlxMemoryEmbeddingProviderAdapter);
  });

  it("omlx embeds through localhost:8000/v1/embeddings with bge-m3 and its placeholder bearer", async () => {
    const captured: Captured[] = [];
    const runtime = await omlxMemoryEmbeddingProviderAdapter.create({
      fetch: embeddingsFetch(captured, 1024),
      cache: new LruEmbeddingCache(),
    });

    const vectors = await runtime.embed(["a fact from my notes"]);

    expect(runtime.model).toBe(DEFAULT_OMLX_EMBEDDING_MODEL);
    expect(runtime.dimension).toBe(1024);
    expect(vectors[0]).toHaveLength(1024);
    expect(captured[0]?.url).toBe("http://localhost:8000/v1/embeddings");
    expect(captured[0]?.authorization).toBe("Bearer omlx-local");
    expect(captured[0]?.body.model).toBe("bge-m3");
  });

  it("omlx embeddings follow OMLX_HOST and send OMLX_API_KEY", async () => {
    process.env.OMLX_HOST = "http://mac-studio.local:8000";
    process.env.OMLX_API_KEY = "omlx-example-not-real";
    const captured: Captured[] = [];
    const runtime = await omlxMemoryEmbeddingProviderAdapter.create({
      model: "all-MiniLM-L6-v2",
      fetch: embeddingsFetch(captured, 384),
      cache: new LruEmbeddingCache(),
    });

    await runtime.embed(["hello"]);

    expect(captured[0]?.url).toBe("http://mac-studio.local:8000/v1/embeddings");
    expect(captured[0]?.authorization).toBe("Bearer omlx-example-not-real");
  });

  it("an omlx embedding model with no known vector size is refused before any request", async () => {
    const captured: Captured[] = [];

    const attempt = omlxMemoryEmbeddingProviderAdapter.create({
      model: "qwen3-8b",
      fetch: embeddingsFetch(captured, 8),
    });

    await expect(attempt).rejects.toBeInstanceOf(ConfigurationError);
    await expect(attempt).rejects.toMatchObject({ code: "embedding_unknown_model" });
    expect(captured).toHaveLength(0);
  });
});
