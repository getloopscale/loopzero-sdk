/** What every `VectorStore` does: the SDK's conformance cases, run against each real engine. */
import type { VectorStore } from "loopzero-sdk";
import { vectorStoreConformanceCases } from "loopzero-sdk/testing";
import { describe, it } from "vitest";

export function describeVectorStore(name: string, open: () => Promise<VectorStore>): void {
  describe(`${name} as a vector store`, () => {
    for (const c of vectorStoreConformanceCases({ create: open })) it(c.name, c.run);
  });
}
