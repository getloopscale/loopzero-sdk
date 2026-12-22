/**
 * The conformance suites `loopzero-sdk/testing` gives to every backend package: the filesystem one
 * against `LocalFilesystem`, and both against a store that breaks the contract, so a backend that
 * passes them has been checked by cases that can fail.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import { LocalFilesystem } from "../src/filesystem/index.js";
import {
  filesystemBackendConformanceCases,
  vectorStoreConformanceCases,
} from "../src/testing/index.js";
import type { VectorStore } from "../src/types/vector-store.js";

const roots: string[] = [];
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true });
});

const localFactory = {
  freshRoot: async () => {
    const root = await mkdtemp(join(tmpdir(), "fs-conformance-"));
    roots.push(root);
    return root;
  },
  open: async (root: string, { readOnly }: { readonly readOnly: boolean }) =>
    new LocalFilesystem({ basePath: root, readOnly }),
};

describe("LocalFilesystem as a filesystem backend", () => {
  for (const c of filesystemBackendConformanceCases(localFactory)) it(c.name, c.run);
});

describe("the conformance suites fail a backend that breaks the contract", () => {
  it("fails a vector store that ignores filters and limits", async () => {
    // Keeps every record and returns them all, closest first, whatever the query asks.
    type Row = { vector: readonly number[]; text: string };
    const indexes = new Map<string, Map<string, Row>>();
    const careless: VectorStore = {
      upsert: async (index, records) => {
        const rows = indexes.get(index) ?? new Map<string, Row>();
        for (const r of records) rows.set(r.id, { vector: r.vector, text: r.text });
        indexes.set(index, rows);
      },
      query: async (index, query) =>
        [...(indexes.get(index) ?? new Map<string, Row>()).entries()]
          .map(([id, r]) => ({
            id,
            text: r.text,
            metadata: {},
            score: r.vector.reduce((s, v, i) => s + v * (query.vector[i] ?? 0), 0),
          }))
          .sort((a, b) => b.score - a.score),
      delete: async () => undefined,
      deleteIndex: async (index) => {
        indexes.delete(index);
      },
    };

    const failed: string[] = [];
    for (const c of vectorStoreConformanceCases({ create: async () => careless })) {
      await c.run().catch(() => failed.push(c.name));
    }

    expect(failed).toEqual(
      expect.arrayContaining([
        "a filter on a string keeps the records that equal it",
        "limit caps the matches, and the default is ten",
        "delete removes the records and ignores ids that are not there",
        "a vector of another dimension rejects and nothing is written",
      ]),
    );
  });

  it("fails a filesystem that lets a path leave its root", async () => {
    class Escaping extends LocalFilesystem {
      override readFile(path: string): Promise<string> {
        return path.startsWith("..") ? Promise.resolve("outside") : super.readFile(path);
      }
    }
    const factory = {
      ...localFactory,
      open: async (root: string) => new Escaping({ basePath: root }),
    };
    const security = filesystemBackendConformanceCases(factory).find((c) =>
      c.name.startsWith("a path outside the root"),
    );

    await expect(security?.run()).rejects.toThrow(/FilesystemSecurityError/);
  });
});
