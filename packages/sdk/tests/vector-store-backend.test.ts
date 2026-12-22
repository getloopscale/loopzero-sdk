/** The shared rules a `VectorStore` backend applies: dimension, duplicates in a batch, filters. */
import { describe, expect, it } from "vitest";

import {
  checkVectorDimension,
  cosineFrom,
  lastRecordPerId,
  vectorFilterPairs,
  vectorMetadataPairs,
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
