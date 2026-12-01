/**
 * A deterministic embedder for the memory tests. It declares `PostgresMemoryEmbedder`, so a change
 * to that published interface fails `tsc` here.
 *
 * Words of one concept share a dimension (`car`, `automobile`, `vehicle`), which is what lets a test
 * show vector search finding a fact that shares no word with the query. Every other word lands on a
 * dimension picked by a hash. Vectors are L2-normalised, as real embedding models return them.
 */
import { createHash } from "node:crypto";

import type { PostgresMemoryEmbedder } from "../src/index.js";

const CONCEPTS: Readonly<Record<string, number>> = {
  car: 0,
  automobile: 0,
  vehicle: 0,
  dog: 1,
  puppy: 1,
  hound: 1,
  coffee: 2,
  espresso: 2,
  latte: 2,
};

const DIMENSION = 16;

function dimensionOf(word: string): number {
  const concept = CONCEPTS[word];
  if (concept !== undefined) return concept;
  return 4 + (createHash("sha256").update(word).digest().readUInt8(0) % (DIMENSION - 4));
}

export function conceptEmbedder(model = "concept-test-v1"): PostgresMemoryEmbedder & {
  readonly calls: string[][];
} {
  const calls: string[][] = [];
  return {
    model,
    dimension: DIMENSION,
    calls,
    async embed(texts) {
      calls.push([...texts]);
      return texts.map((text) => {
        const v = new Array<number>(DIMENSION).fill(0);
        for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
          v[dimensionOf(word)] = (v[dimensionOf(word)] ?? 0) + 1;
        }
        const norm = Math.hypot(...v) || 1;
        return v.map((x) => x / norm);
      });
    },
  };
}
