/**
 * The HNSW index of `PostgresMemory` (OC-131) against a real PostgreSQL with pgvector: which index is
 * built for which embedder, that recall can be answered from it, and when the search stays exact.
 */
import { MemoryAdapterError, type MemoryContext } from "loopzero-sdk";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";

import { PostgresMemory, type PostgresMemoryEmbedder } from "../src/index.js";
import { hybridRecallSql, vectorLiteral } from "../src/internal/memory-queries.js";
import { annIndexPlan } from "../src/internal/vector-index.js";
import { conceptEmbedder } from "./_concept-embedder.js";
import { adminQuery, dropCreatedSchemas, freshSchemaName, NO_PG, PG_URL } from "./_postgres.js";

afterAll(dropCreatedSchemas);

const ALICE: MemoryContext = { userId: "alice" };

const open: PostgresMemory[] = [];
afterAll(async () => {
  for (const m of open.splice(0)) await m.dispose();
});

function memory(
  schemaName: string,
  embedder: PostgresMemoryEmbedder | undefined,
  extra: { vectorIndex?: "hnsw" | "exact"; efSearch?: number } = {},
): PostgresMemory {
  const m = new PostgresMemory({
    connectionString: PG_URL,
    schemaName,
    ...(embedder === undefined ? {} : { embedder }),
    ...extra,
  });
  open.push(m);
  return m;
}

/** An embedder of `dimension` whose vectors put each text on a dimension picked from its length. */
function wideEmbedder(model: string, dimension: number): PostgresMemoryEmbedder {
  return {
    model,
    dimension,
    embed: (texts) =>
      Promise.resolve(
        texts.map((text) => {
          const v = new Array<number>(dimension).fill(0.001);
          v[text.length % dimension] = 1;
          return v;
        }),
      ),
  };
}

async function hnswIndexes(schemaName: string): Promise<{ indexname: string; indexdef: string }[]> {
  // pg_indexes runs pg_get_indexdef over every schema's indexes, and other test files drop their
  // schemas in parallel ("could not open relation with OID"). Filter by schema and access method
  // first, so the definition is read only for this schema's indexes.
  const { rows } = await adminQuery(
    `SELECT c.relname AS indexname, pg_get_indexdef(c.oid) AS indexdef
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN pg_am a ON a.oid = c.relam
      WHERE n.nspname = $1 AND c.relkind = 'i' AND a.amname = 'hnsw'
      ORDER BY c.relname`,
    [schemaName],
  );
  return rows as { indexname: string; indexdef: string }[];
}

describe.skipIf(NO_PG)("PostgresMemory HNSW index", () => {
  it("builds one HNSW index over vector for the embedder's model and records it", async () => {
    const schema = freshSchemaName("hnsw");
    const m = memory(schema, conceptEmbedder());
    await m.initialize();

    const indexes = await hnswIndexes(schema);
    expect(indexes).toHaveLength(1);
    expect(indexes[0]?.indexdef).toContain("vector_cosine_ops");
    expect(indexes[0]?.indexdef).toContain("'concept-test-v1'::text");
    const { rows } = await adminQuery(
      `SELECT model, dimension, element_type FROM "${schema}".memory_vector_indexes`,
    );
    expect(rows).toEqual([{ model: "concept-test-v1", dimension: 16, element_type: "vector" }]);
    expect((await m.status()).vectorIndex).toBe("hnsw");
  });

  it("builds the index once when several stores open the same schema at the same time", async () => {
    const schema = freshSchemaName("hnsw_race");
    await Promise.all(
      Array.from({ length: 4 }, () => memory(schema, conceptEmbedder()).initialize()),
    );
    expect(await hnswIndexes(schema)).toHaveLength(1);
  });

  it("builds a second index for a second model in the same schema", async () => {
    const schema = freshSchemaName("hnsw_models");
    await memory(schema, conceptEmbedder("model-a")).initialize();
    await memory(schema, conceptEmbedder("model-b")).initialize();
    expect(await hnswIndexes(schema)).toHaveLength(2);
  });

  it("indexes a model whose name holds a quote", async () => {
    const schema = freshSchemaName("hnsw_quote");
    const m = memory(schema, conceptEmbedder("vendor's-model"));
    await m.write("my car is red", ALICE);
    expect((await m.recall("automobile", ALICE)).map((f) => f.content)).toEqual(["my car is red"]);
    expect(await hnswIndexes(schema)).toHaveLength(1);
  });

  it("answers the hybrid query from the HNSW index when the planner is kept off a scan", async () => {
    const schema = freshSchemaName("hnsw_plan");
    const embedder = conceptEmbedder();
    const m = memory(schema, embedder);
    for (let i = 0; i < 40; i++) await m.write(`note ${String(i)} about my car`, ALICE);
    const plan = annIndexPlan(embedder.model, embedder.dimension)!;
    const [query] = await embedder.embed(["vehicle"]);

    const client = new pg.Client({ connectionString: PG_URL });
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL enable_seqscan = off");
      const explained = await client.query(`EXPLAIN ${hybridRecallSql(`"${schema}"`, plan)}`, [
        "alice",
        null,
        null,
        null,
        "vehicle",
        50,
        vectorLiteral(query ?? []),
        embedder.model,
      ]);
      await client.query("ROLLBACK");
      const text = explained.rows.map((r: { "QUERY PLAN": string }) => r["QUERY PLAN"]).join("\n");
      expect(text).toContain(plan.indexName);
    } finally {
      await client.end();
    }
  });

  it("plans a recall over one large scope through the HNSW index without any planner setting", async () => {
    const schema = freshSchemaName("hnsw_scope_plan");
    const embedder = wideEmbedder("plan-64", 64);
    await memory(schema, embedder).initialize();
    const rows = 10_000;
    await adminQuery(
      `INSERT INTO "${schema}".memory_facts (fact_id, user_id, content) ` +
        "SELECT 'f' || g, 'alice', 'fact ' || g FROM generate_series(1, $1::int) g",
      [rows],
    );
    await adminQuery(
      `INSERT INTO "${schema}".memory_embeddings (fact_id, model, dimension, embedding) ` +
        "SELECT 'f' || g, $2, 64, (SELECT array_agg(random() - 0.5)::vector FROM generate_series(1, 64) WHERE g > 0) " +
        "FROM generate_series(1, $1::int) g",
      [rows, embedder.model],
    );
    await adminQuery(`ANALYZE "${schema}".memory_facts`);
    await adminQuery(`ANALYZE "${schema}".memory_embeddings`);
    const plan = annIndexPlan(embedder.model, embedder.dimension)!;
    const query = vectorLiteral(Array.from({ length: 64 }, (_, i) => (i % 2 === 0 ? 0.5 : -0.5)));

    const { rows: planRows } = await adminQuery(`EXPLAIN ${hybridRecallSql(`"${schema}"`, plan)}`, [
      "alice",
      null,
      null,
      null,
      "zzzz",
      10,
      query,
      embedder.model,
    ]);

    const text = (planRows as { "QUERY PLAN": string }[]).map((r) => r["QUERY PLAN"]).join("\n");
    expect(text).toContain(plan.indexName);
  }, 180_000);

  it("stores a 3,072-dimension model in a halfvec HNSW index and recalls through it", async () => {
    const schema = freshSchemaName("hnsw_half");
    const m = memory(schema, wideEmbedder("wide-3072", 3072));
    await m.write("abc", ALICE);
    await m.write("abcdefgh", ALICE);

    expect((await hnswIndexes(schema))[0]?.indexdef).toContain("halfvec_cosine_ops");
    expect((await m.recall("xyz", ALICE, 1)).map((f) => f.content)).toEqual(["abc"]);
  });

  it("keeps the exact scan for a dimension above pgvector's 4,000 index limit", async () => {
    const schema = freshSchemaName("hnsw_huge");
    const m = memory(schema, wideEmbedder("huge-4096", 4096));
    await m.write("abc", ALICE);

    expect(await hnswIndexes(schema)).toEqual([]);
    expect((await m.status()).vectorIndex).toBe("exact");
    expect((await m.recall("xyz", ALICE, 1)).map((f) => f.content)).toEqual(["abc"]);
  });

  it("builds no index with vectorIndex exact", async () => {
    const schema = freshSchemaName("hnsw_off");
    const m = memory(schema, conceptEmbedder(), { vectorIndex: "exact" });
    await m.write("my car is red", ALICE);

    expect(await hnswIndexes(schema)).toEqual([]);
    expect((await m.status()).vectorIndex).toBe("exact");
    expect((await m.recall("automobile", ALICE)).map((f) => f.content)).toEqual(["my car is red"]);
  });

  it("reports no vector index without an embedder", async () => {
    const m = memory(freshSchemaName("hnsw_none"), undefined);
    expect((await m.status()).vectorIndex).toBe("none");
  });

  it("fills a recall narrowed to one user among many, with a candidate list smaller than the store", async () => {
    const schema = freshSchemaName("hnsw_scope");
    const m = memory(schema, conceptEmbedder(), { efSearch: 4 });
    const others = Array.from({ length: 300 }, (_, i) => ({
      sourceId: `other-${String(i)}`,
      text: `vehicle number ${String(i)}`,
    }));
    await m.importFacts(others, { userId: "bob" });
    for (let i = 0; i < 12; i++) await m.write(`alice car ${String(i)}`, ALICE);

    const hits = await m.recall("zzzz automobile", ALICE, 12);
    expect(hits).toHaveLength(12);
    expect(hits.every((h) => h.content.startsWith("alice car"))).toBe(true);
  });
});

describe("PostgresMemory vector index options", () => {
  it("refuses an efSearch outside 1..1000 as invalid input", () => {
    const build = (): PostgresMemory =>
      new PostgresMemory({ connectionString: "postgres://u@db.example/d", efSearch: 0 });
    expect(build).toThrow(MemoryAdapterError);
    expect(build).toThrow(/efSearch/);
  });

  it("refuses an unknown vectorIndex", () => {
    expect(
      () =>
        new PostgresMemory({
          connectionString: "postgres://u@db.example/d",
          vectorIndex: "ivfflat" as never,
        }),
    ).toThrow(/vectorIndex/);
  });
});
