/** The shared rules a `VectorStore` backend applies: dimension, duplicates in a batch, filters. */
import { describe, expect, it } from "vitest";

import {
  ConfigurationError,
  checkVectorDimension,
  cosineFrom,
  isTransientFailure,
  lastRecordPerId,
  VectorStoreError,
  vectorFilterPairs,
  vectorIndexName,
  vectorMetadataPairs,
  vectorStoreCall,
} from "../src/index.js";

describe("checkVectorDimension", () => {
  it("accepts a vector of the index's length", () => {
    expect(() => checkVectorDimension("docs", 3, [0, 1, 0])).not.toThrow();
  });

  it("rejects another length with vector_dimension_mismatch", () => {
    expect(() => checkVectorDimension("docs", 3, [0, 1])).toThrow(
      expect.objectContaining({ code: "vector_dimension_mismatch" }),
    );
  });

  it("rejects a vector with a value that is not finite", () => {
    expect(() => checkVectorDimension("docs", 2, [0, Number.NaN])).toThrow(
      expect.objectContaining({ code: "vector_dimension_mismatch" }),
    );
  });
  it("rejects a zero vector with vector_zero", () => {
    expect(() => checkVectorDimension("docs", 3, [0, 0, 0])).toThrow(
      expect.objectContaining({ name: "ConfigurationError", code: "vector_zero" }),
    );
  });

  it("accepts a vector with one value that is not zero", () => {
    expect(() => checkVectorDimension("docs", 3, [0, 0, -0.001])).not.toThrow();
  });
});

describe("vectorIndexName", () => {
  it("keeps a name of lowercase letters, digits, _ and - as it is", () => {
    expect(vectorIndexName("docs_2024-v1")).toBe("docs_2024-v1");
    expect(vectorIndexName("docs", { prefix: "agent-" })).toBe("agent-docs");
  });

  it("maps a name an engine refuses to a safe one that keeps a readable part", () => {
    const name = vectorIndexName("My Docs:v1");
    expect(name).toMatch(/^my-docs-v1-[0-9a-f]{12}$/);
  });

  it("does not keep a name shaped like the engine name of another one", () => {
    for (const options of [{}, { prefix: "p-" }]) {
      const mapped = vectorIndexName("a/b", options);
      const shaped = mapped.slice((options as { prefix?: string }).prefix?.length ?? 0);
      expect(vectorIndexName(shaped, options)).not.toBe(mapped);
    }
    const bareHash = vectorIndexName("!");
    expect(vectorIndexName(bareHash)).not.toBe(bareHash);
  });

  it("still keeps a name that only ends in a short hex run", () => {
    expect(vectorIndexName("build-2024")).toBe("build-2024");
    expect(vectorIndexName("release-abc123")).toBe("release-abc123");
  });

  it("gives the same engine name for the same index every time", () => {
    expect(vectorIndexName("a/b", { prefix: "p-" })).toBe(vectorIndexName("a/b", { prefix: "p-" }));
  });

  it("never gives two names the same engine name", () => {
    const names = [
      "Docs",
      "docs",
      "DOCS",
      "a:b",
      "a/b",
      "a b",
      "a-b",
      "ünï",
      "uni",
      "",
      "x",
      "-x-",
    ];
    const engine = names.map((n) => vectorIndexName(n, { minLength: 3 }));
    expect(new Set(engine).size).toBe(names.length);
  });

  it("maps a name shorter than the engine allows", () => {
    expect(vectorIndexName("x", { minLength: 3 })).toMatch(/^x-[0-9a-f]{12}$/);
  });

  it("keeps a long name within the engine's length", () => {
    const name = vectorIndexName("N".repeat(600), { prefix: "agent-", maxLength: 255 });
    expect(name.length).toBeLessThanOrEqual(255);
    expect(name.startsWith("agent-")).toBe(true);
    expect(name).toMatch(/^[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/);
  });

  it("keeps a name the engine's own pattern takes", () => {
    expect(vectorIndexName("Docs.v1", { keep: /^[A-Za-z0-9_.-]+$/ })).toBe("Docs.v1");
    expect(vectorIndexName("a:b", { keep: /^[A-Za-z0-9_.-]+$/ })).toMatch(/^a-b-[0-9a-f]{12}$/);
  });

  it("rejects a prefix outside the safe characters", () => {
    expect(() => vectorIndexName("docs", { prefix: "Agent:" })).toThrow(
      expect.objectContaining({ name: "ConfigurationError", code: "vector_index_prefix_invalid" }),
    );
  });
});

describe("lastRecordPerId", () => {
  it("keeps the last record given for an id", () => {
    const kept = lastRecordPerId([
      { id: "a", vector: [1], text: "first" },
      { id: "b", vector: [1], text: "other" },
      { id: "a", vector: [1], text: "second" },
    ]);

    expect(kept.map((r) => `${r.id}:${r.text}`)).toEqual(["b:other", "a:second"]);
  });
});

describe("vector metadata pairs", () => {
  it("keeps the type of a value, so a number and its text differ", () => {
    expect(vectorMetadataPairs({ year: 2024 })).not.toEqual(vectorMetadataPairs({ year: "2024" }));
  });

  it("gives no pairs for a record without metadata", () => {
    expect(vectorMetadataPairs(undefined)).toEqual([]);
  });
});

describe("vectorFilterPairs", () => {
  it("makes one any-of list per key", () => {
    expect(vectorFilterPairs({ lang: ["pt", "es"], draft: false })).toEqual([
      ['["lang","pt"]', '["lang","es"]'],
      ['["draft",false]'],
    ]);
  });

  it("matches nothing when a key has an empty list", () => {
    expect(vectorFilterPairs({ lang: "en", tag: [] })).toBeUndefined();
  });

  it("gives no condition for an absent filter", () => {
    expect(vectorFilterPairs(undefined)).toEqual([]);
  });

  it("produces the same string for a filter value as for the stored pair", () => {
    const stored = vectorMetadataPairs({ lang: "it's" });

    expect(vectorFilterPairs({ lang: "it's" })).toEqual([stored]);
  });
});

describe("cosineFrom", () => {
  it("turns a cosine distance and a half-shifted score back into cosine", () => {
    expect([cosineFrom.distance(2), cosineFrom.halfShifted(0.5)]).toEqual([-1, 0]);
  });
});

describe("isTransientFailure", () => {
  it("is true for a refused connection anywhere in the cause chain", () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    expect(isTransientFailure(new TypeError("fetch failed", { cause: refused }))).toBe(true);
  });

  it("is true for an HTTP 503 and a 429, as status, statusCode or meta.statusCode", () => {
    expect(isTransientFailure({ status: 503 })).toBe(true);
    expect(isTransientFailure({ statusCode: 429 })).toBe(true);
    expect(isTransientFailure({ meta: { statusCode: 502 } })).toBe(true);
  });

  it("is false for a request the server refused", () => {
    expect(isTransientFailure({ status: 400 })).toBe(false);
    expect(isTransientFailure({ meta: { statusCode: 422 } })).toBe(false);
    expect(isTransientFailure(new Error("bad request"))).toBe(false);
  });
});

describe("vectorStoreCall", () => {
  it("turns an engine error into a VectorStoreError with the engine error as cause", async () => {
    const cause = Object.assign(new Error("Unprocessable Entity"), { status: 422 });
    const error = await vectorStoreCall("qdrant", "upsert", "docs", () =>
      Promise.reject(cause),
    ).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(VectorStoreError);
    expect(error).toMatchObject({
      name: "VectorStoreError",
      code: "vector_store_failed",
      backend: "qdrant",
      operation: "upsert",
      index: "docs",
      isRetryable: false,
      cause,
    });
  });

  it("marks a connection failure retryable", async () => {
    const cause = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
    await expect(
      vectorStoreCall("chroma", "query", "docs", () => Promise.reject(cause)),
    ).rejects.toMatchObject({ name: "VectorStoreError", isRetryable: true });
  });

  it("lets an SDK error through as it is", async () => {
    const config = new ConfigurationError("wrong dimension", { code: "vector_dimension_mismatch" });
    await expect(
      vectorStoreCall("qdrant", "query", "docs", () => Promise.reject(config)),
    ).rejects.toBe(config);
  });

  it("marks retryable an error the backend names as transient", async () => {
    class ClientConnectionError extends Error {}
    await expect(
      vectorStoreCall(
        "chroma",
        "query",
        "docs",
        () => Promise.reject(new ClientConnectionError("cannot connect")),
        (error) => error instanceof ClientConnectionError,
      ),
    ).rejects.toMatchObject({ name: "VectorStoreError", isRetryable: true });
  });

  it("returns the call's value", async () => {
    await expect(vectorStoreCall("qdrant", "query", "docs", async () => 7)).resolves.toBe(7);
  });
});

describe("VectorStoreError", () => {
  it("names the refused ids of a partial batch and is not retryable", () => {
    const error = new VectorStoreError(
      "opensearch",
      "upsert",
      "docs",
      { status: 503 },
      {
        refusedIds: ["b"],
        detail: "refused 1 of 2 records",
      },
    );
    expect(error.refusedIds).toEqual(["b"]);
    expect(error.isRetryable).toBe(false);
    expect(error.message).toBe(
      'opensearch upsert on vector index "docs" failed: refused 1 of 2 records',
    );
  });
});
