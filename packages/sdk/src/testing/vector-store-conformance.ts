import { deepStrictEqual } from "node:assert/strict";
import { createHash } from "node:crypto";
import type { VectorMatch, VectorRecord, VectorStore } from "../types/vector-store.js";

/** One named check of the {@link VectorStore} contract. */
export interface VectorStoreConformanceCase {
  /** Stable name, e.g. `"an index that does not exist has no matches"`. */
  readonly name: string;
  /** Resolves when the store obeys the rule; throws an `Error` describing the violation. */
  run(): Promise<void>;
}

/** How the suite obtains stores to check. */
export interface VectorStoreFactory {
  /**
   * A store per case. Stores may share one backend: every case writes to indexes of its own, named
   * with a fresh suffix, so cases never see each other's records.
   */
  create(): Promise<VectorStore>;
  /** Called with each store when its case ends, to close connections. */
  dispose?(store: VectorStore): Promise<void>;
  /**
   * Turns a case's index name into one the backend accepts. Defaults to the name unchanged, which
   * is lowercase letters, digits and dashes, at most 48 characters.
   */
  indexName?(name: string): string;
}

/** How close two scores must be to count as equal: backends compute cosine in float32. */
const SCORE_TOLERANCE = 1e-3;
let counter = 0;

function freshIndex(factory: VectorStoreFactory, label: string): string {
  counter += 1;
  const name = `c-${label}-${process.pid.toString(36)}-${Date.now().toString(36)}-${counter}`;
  return factory.indexName?.(name) ?? name;
}

function fail(rule: string, detail: string): never {
  throw new Error(`VectorStore rule violated: ${rule}\n${detail}`);
}

function expectEqual(actual: unknown, expected: unknown, rule: string): void {
  try {
    deepStrictEqual(JSON.parse(JSON.stringify(actual)), JSON.parse(JSON.stringify(expected)));
  } catch (cause) {
    fail(rule, cause instanceof Error ? cause.message : String(cause));
  }
}

function expectScore(actual: number | undefined, expected: number, rule: string): void {
  if (actual === undefined || Math.abs(actual - expected) > SCORE_TOLERANCE) {
    fail(rule, `expected a score of ${expected}, got ${String(actual)}`);
  }
}

async function withStore(
  factory: VectorStoreFactory,
  body: (store: VectorStore) => Promise<void>,
): Promise<void> {
  const store = await factory.create();
  try {
    await body(store);
  } finally {
    await factory.dispose?.(store);
  }
}

/** A unit vector along axis `axis` of a space with `dimension` axes. */
function axis(index: number, dimension = 4, sign = 1): number[] {
  return Array.from({ length: dimension }, (_, i) => (i === index ? sign : 0));
}

function passage(
  id: string,
  vector: readonly number[],
  metadata?: VectorRecord["metadata"],
): VectorRecord {
  return { id, vector, text: `passage ${id}`, ...(metadata === undefined ? {} : { metadata }) };
}

const ids = (matches: readonly VectorMatch[]): string[] => matches.map((m) => m.id);

/** Records spread over a filterable set of metadata, all at the same distance from axis 0. */
function catalogue(): VectorRecord[] {
  const near = [0.9, 0.1, 0.1, 0.1];
  return [
    passage("en-1", near, { lang: "en", year: 2024, draft: false }),
    passage("en-2", near, { lang: "en", year: 2025, draft: true }),
    passage("pt-1", near, { lang: "pt", year: 2024, draft: false }),
    passage("es-1", near, { lang: "es", year: 2025, draft: false }),
  ];
}

function readCases(factory: VectorStoreFactory): VectorStoreConformanceCase[] {
  return [
    {
      name: "an index that does not exist has no matches",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "absent");
          expectEqual(
            await store.query(index, { vector: axis(0) }),
            [],
            "query on an index never written MUST resolve to [] (not throw)",
          );
        }),
    },
    {
      name: "the closest record comes first, with its text and metadata",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "order");
          await store.upsert(index, [
            passage("far", axis(1)),
            passage("near", [0.8, 0.6, 0, 0], { lang: "en", year: 2025, draft: true }),
            passage("same", axis(0)),
          ]);
          const matches = await store.query(index, { vector: axis(0) });
          expectEqual(ids(matches), ["same", "near", "far"], "matches MUST be closest first");
          expectEqual(
            matches[1],
            {
              id: "near",
              score: matches[1]?.score,
              text: "passage near",
              metadata: { lang: "en", year: 2025, draft: true },
            },
            "a match MUST carry the record's text and metadata as written, with their types",
          );
        }),
    },
    {
      name: "the score is the cosine similarity, from -1 to 1",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "cosine");
          await store.upsert(index, [
            passage("same", [2, 0, 0, 0]),
            passage("near", [0.8, 0.6, 0, 0]),
            passage("orthogonal", axis(1)),
            passage("opposite", axis(0, 4, -1)),
          ]);
          const byId = new Map(
            (await store.query(index, { vector: axis(0) })).map((m) => [m.id, m.score]),
          );
          const rule = "score MUST be the cosine similarity of the query and the record";
          expectScore(byId.get("same"), 1, `${rule} (same direction, other length)`);
          expectScore(byId.get("near"), 0.8, rule);
          expectScore(byId.get("orthogonal"), 0, rule);
          expectScore(byId.get("opposite"), -1, rule);
        }),
    },
    {
      name: "a query vector of any length scores by cosine",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "long-query");
          await store.upsert(index, [passage("near", [1.6, 1.2, 0, 0])]);
          const [match] = await store.query(index, { vector: [3, 0, 0, 0] });
          expectScore(match?.score, 0.8, "score MUST NOT depend on the length of the query vector");
        }),
    },
    {
      // Unit vectors hide this: an engine can skip normalizing on its filtered search path only.
      name: "a filtered query scores by cosine whatever the length of the vectors",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "long-filtered");
          await store.upsert(index, [
            passage("near", [1.6, 1.2, 0, 0], { lang: "en" }),
            passage("other", [0, 3, 0, 0], { lang: "pt" }),
          ]);
          const matches = await store.query(index, {
            vector: [3, 0, 0, 0],
            filter: { lang: "en" },
          });
          expectEqual(ids(matches), ["near"], "the filter MUST keep only the matching record");
          expectScore(
            matches[0]?.score,
            0.8,
            "a filtered query MUST score by cosine whatever the length of the vectors",
          );
        }),
    },
    {
      name: "a record without metadata reads back with empty metadata",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "no-meta");
          await store.upsert(index, [passage("bare", axis(0))]);
          const [match] = await store.query(index, { vector: axis(0) });
          expectEqual(match?.metadata, {}, "metadata MUST be {} when the record had none");
        }),
    },
    {
      name: "limit caps the matches, and the default is ten",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "limit");
          await store.upsert(
            index,
            Array.from({ length: 12 }, (_, i) => passage(`r${i}`, [1, i / 12, 0, 0])),
          );
          const three = await store.query(index, { vector: axis(0), limit: 3 });
          expectEqual(ids(three), ["r0", "r1", "r2"], "limit MUST keep the closest records");
          const all = await store.query(index, { vector: axis(0) });
          if (all.length !== 10) fail("the default limit MUST be 10", `got ${all.length}`);
        }),
    },
    {
      name: "indexes keep their records apart",
      run: () =>
        withStore(factory, async (store) => {
          const first = freshIndex(factory, "apart-a");
          const second = freshIndex(factory, "apart-b");
          await store.upsert(first, [passage("in-first", axis(0))]);
          await store.upsert(second, [passage("in-second", axis(0))]);
          expectEqual(
            ids(await store.query(first, { vector: axis(0) })),
            ["in-first"],
            "a query MUST see only its own index",
          );
        }),
    },
  ];
}

function filterCases(factory: VectorStoreFactory): VectorStoreConformanceCase[] {
  const filtered = (
    label: string,
    filter: NonNullable<Parameters<VectorStore["query"]>[1]["filter"]>,
    expected: string[],
    rule: string,
  ): VectorStoreConformanceCase => ({
    name: label,
    run: () =>
      withStore(factory, async (store) => {
        const index = freshIndex(factory, "filter");
        await store.upsert(index, catalogue());
        const matches = await store.query(index, { vector: axis(0), filter });
        expectEqual(ids(matches).sort(), [...expected].sort(), rule);
      }),
  });
  return [
    filtered(
      "a filter on a string keeps the records that equal it",
      { lang: "en" },
      ["en-1", "en-2"],
      "a scalar filter value MUST match by equality",
    ),
    filtered(
      "a filter on a number and a boolean keeps the records that equal them",
      { year: 2024, draft: false },
      ["en-1", "pt-1"],
      "number and boolean filter values MUST match by equality, and every key MUST match",
    ),
    filtered(
      "a list in a filter matches any of its values",
      { lang: ["pt", "es"] },
      ["pt-1", "es-1"],
      "a list filter value MUST match any of its values",
    ),
    filtered(
      "an empty list in a filter matches nothing",
      { lang: [] },
      [],
      "an empty list filter value MUST match no record",
    ),
    filtered(
      "a filter value of another type matches nothing",
      { year: "2024" },
      [],
      "a filter value MUST match only a metadata value of the same type",
    ),
    filtered(
      "a filter value with a quote is matched as text",
      { lang: "it's" },
      [],
      "a quote in a filter value MUST be compared as text, never break the query",
    ),
    filtered(
      "a filter on a key no record has matches nothing",
      { team: "core" },
      [],
      "a filter key MUST match only records that carry it",
    ),
  ];
}

function writeCases(factory: VectorStoreFactory): VectorStoreConformanceCase[] {
  return [
    {
      name: "a record with the same id replaces the one before",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "replace");
          await store.upsert(index, [passage("doc", axis(1), { v: 1 })]);
          await store.upsert(index, [
            { id: "doc", vector: axis(0), text: "second", metadata: { v: 2 } },
          ]);
          const matches = await store.query(index, { vector: axis(0) });
          expectEqual(
            matches.map((m) => ({ id: m.id, text: m.text, metadata: m.metadata })),
            [{ id: "doc", text: "second", metadata: { v: 2 } }],
            "upsert MUST replace the record with the same id: vector, text and metadata",
          );
          expectScore(matches[0]?.score, 1, "the replaced record MUST be found by its new vector");
        }),
    },
    {
      name: "of two records with one id in a batch, the last is kept",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "batch-dup");
          await store.upsert(index, [
            { id: "x", vector: axis(0), text: "first" },
            { id: "x", vector: axis(0), text: "second" },
          ]);
          expectEqual(
            (await store.query(index, { vector: axis(0) })).map((m) => m.text),
            ["second"],
            "upsert MUST keep the last of two records with one id in the same call",
          );
        }),
    },
    {
      name: "delete removes the records and ignores ids that are not there",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "delete");
          await store.upsert(index, [
            passage("keep", axis(0)),
            passage("drop", axis(0)),
            passage("o'hara", axis(0)),
          ]);
          await store.delete(index, ["drop", "o'hara", "never-written"]);
          expectEqual(
            ids(await store.query(index, { vector: axis(0) })),
            ["keep"],
            "delete MUST remove the named records and leave the rest",
          );
        }),
    },
    {
      name: "delete on an index that does not exist is ignored",
      run: () =>
        withStore(factory, async (store) => {
          await store.delete(freshIndex(factory, "delete-absent"), ["x"]);
        }),
    },
    {
      name: "deleteIndex removes the index and its records",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "drop-index");
          const other = freshIndex(factory, "drop-index-other");
          await store.upsert(index, [passage("gone", axis(0))]);
          await store.upsert(other, [passage("stays", axis(0))]);
          await store.deleteIndex(index);
          expectEqual(
            ids(await store.query(other, { vector: axis(0) })),
            ["stays"],
            "deleteIndex MUST leave the other indexes as they were",
          );
          expectEqual(
            await store.query(index, { vector: axis(0) }),
            [],
            "an index MUST have no matches after deleteIndex",
          );
          await store.upsert(index, [passage("again", axis(1, 3))]);
          expectEqual(
            ids(await store.query(index, { vector: axis(1, 3) })),
            ["again"],
            "an index written after deleteIndex MUST start over, with the dimension of its new first vector",
          );
        }),
    },
    {
      name: "deleteIndex on an index that does not exist is ignored",
      run: () =>
        withStore(factory, async (store) => {
          await store.deleteIndex(freshIndex(factory, "drop-absent"));
        }),
    },
    {
      name: "a vector of another dimension rejects and nothing is written",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "dimension");
          await store.upsert(index, [passage("first", axis(0))]);
          let rejected = false;
          try {
            await store.upsert(index, [passage("fits", axis(1)), passage("wrong", axis(0, 3))]);
          } catch {
            rejected = true;
          }
          if (!rejected) {
            fail(
              "upsert MUST reject a vector whose length differs from the index's",
              "it resolved",
            );
          }
          expectEqual(
            ids(await store.query(index, { vector: axis(1) })).sort(),
            ["first"],
            "a rejected upsert MUST write none of its records",
          );
        }),
    },
    {
      name: "a zero vector rejects with ConfigurationError and nothing is written",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "zero");
          await store.upsert(index, [passage("first", axis(0))]);
          await expectConfigurationError(
            () => store.upsert(index, [passage("fits", axis(1)), passage("zero", [0, 0, 0, 0])]),
            "upsert MUST reject a zero vector, which has no direction and so no cosine",
          );
          expectEqual(
            ids(await store.query(index, { vector: axis(1) })).sort(),
            ["first"],
            "an upsert rejected for a zero vector MUST write none of its records",
          );
        }),
    },
    {
      name: "a rejected first upsert does not fix the dimension of the index",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "rejected-first");
          await expectConfigurationError(
            () => store.upsert(index, [passage("long", axis(0, 4)), passage("short", axis(0, 3))]),
            "upsert MUST reject a batch whose vectors disagree on the dimension",
          );
          await expectConfigurationError(
            () => store.upsert(index, [passage("zero", [0, 0, 0, 0, 0])]),
            "upsert MUST reject a zero vector",
          );
          await store.upsert(index, [passage("fits", axis(1, 3))]);
          expectEqual(
            ids(await store.query(index, { vector: axis(1, 3) })),
            ["fits"],
            "a rejected batch MUST leave the index as if it never ran, so the first accepted batch sets its dimension",
          );
        }),
    },
    {
      name: "a zero vector of the wrong length reports the dimension mismatch",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "zero-wrong-length");
          await store.upsert(index, [passage("first", axis(0))]);
          await expectConfigurationError(
            () => store.upsert(index, [passage("zero", [0, 0])]),
            "upsert MUST check the index dimension before the zero vector, so every store reports the same code",
            "vector_dimension_mismatch",
          );
          await expectConfigurationError(
            () => store.query(index, { vector: [0, 0] }),
            "query MUST check the index dimension before the zero vector, so every store reports the same code",
            "vector_dimension_mismatch",
          );
        }),
    },
    {
      name: "a zero query vector rejects with ConfigurationError",
      run: () =>
        withStore(factory, async (store) => {
          const index = freshIndex(factory, "zero-query");
          await store.upsert(index, [passage("first", axis(0))]);
          await expectConfigurationError(
            () => store.query(index, { vector: [0, 0, 0, 0] }),
            "query MUST reject a zero vector, which has no cosine with any record",
          );
        }),
    },
    {
      name: "any index name works and keeps its records apart",
      run: () =>
        withStore(factory, async (store) => {
          // Names engines refuse as they are: upper case, separators, spaces, non-ASCII, one
          // character, and long. Each must work, and none may see another's records.
          const unique = freshIndex(factory, "names");
          const names = [
            "x",
            "Docs",
            "docs",
            "a:b",
            "a/b",
            "a b",
            "ünï",
            `${unique}-${"n".repeat(200)}`,
          ];
          await expectEachIndexHoldsItsOwn(store, names);
        }),
    },
    {
      name: "a name shaped like another name's engine name keeps its records apart",
      run: () =>
        withStore(factory, async (store) => {
          // A store that keeps names its engine takes and maps the others to a readable part plus a
          // hash must not keep a name that already has the shape of a mapped one: "a/b" maps to
          // "a-b-<hash of a/b>", which the engine also takes (#219).
          const shortHash = (name: string) =>
            createHash("sha256").update(name).digest("hex").slice(0, 12);
          const names = [
            "a/b",
            `a-b-${shortHash("a/b")}`,
            "Docs",
            `docs-${shortHash("Docs")}`,
            "!",
            shortHash("!"),
          ];
          await expectEachIndexHoldsItsOwn(store, names);
        }),
    },
  ];
}

/** Writes one record to each index, reads each back alone, and drops the indexes after. */
async function expectEachIndexHoldsItsOwn(
  store: VectorStore,
  names: readonly string[],
): Promise<void> {
  for (const name of names) await store.deleteIndex(name);
  try {
    for (const [i, name] of names.entries()) {
      await store.upsert(name, [passage(`record-${i}`, axis(0))]);
    }
    for (const [i, name] of names.entries()) {
      expectEqual(
        ids(await store.query(name, { vector: axis(0) })),
        [`record-${i}`],
        `index ${JSON.stringify(name)} MUST hold only its own records`,
      );
    }
  } finally {
    for (const name of names) await store.deleteIndex(name);
  }
}

async function expectConfigurationError(
  call: () => Promise<unknown>,
  rule: string,
  code?: string,
): Promise<void> {
  try {
    await call();
  } catch (error) {
    const name = error instanceof Error ? error.name : typeof error;
    if (name !== "ConfigurationError") fail(rule, `it rejected with ${name}: ${String(error)}`);
    const actual = (error as { code?: unknown }).code;
    if (code !== undefined && actual !== code)
      fail(rule, `it rejected with code ${String(actual)}`);
    return;
  }
  fail(rule, "it resolved");
}

/**
 * The cases every {@link VectorStore} passes, runner-free: wrap each in the runner's `it`.
 *
 * ```ts
 * for (const c of vectorStoreConformanceCases({ create: async () => new MyStore() })) it(c.name, c.run);
 * ```
 */
export function vectorStoreConformanceCases(
  factory: VectorStoreFactory,
): readonly VectorStoreConformanceCase[] {
  return [...readCases(factory), ...filterCases(factory), ...writeCases(factory)];
}
