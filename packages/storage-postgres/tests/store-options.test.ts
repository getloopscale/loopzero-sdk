/** Option validation, schema-name rules and lock keys: no database needed. */
import { ConfigurationError } from "loopzero-sdk/errors";
import { describe, expect, it } from "vitest";

import { PostgresSessionStore, PostgresStorageError } from "../src/index.js";
import { advisoryLockKey } from "../src/internal/lock-key.js";
import { quoteSchemaName } from "../src/internal/schema-name.js";

describe("PostgresSessionStore options", () => {
  it("refuses neither connectionString nor pool with a ConfigurationError", () => {
    expect(() => new PostgresSessionStore({})).toThrow(ConfigurationError);
    expect(() => new PostgresSessionStore({})).toThrow(
      /exactly one of connectionString and pool \(got neither\)/,
    );
  });

  it("refuses both connectionString and pool", () => {
    const pool = {
      query: async () => ({ rows: [] }),
      connect: async () => ({ query: async () => ({ rows: [] }), release: () => undefined }),
      end: async () => undefined,
    };
    expect(() => new PostgresSessionStore({ connectionString: "postgres://h/db", pool })).toThrow(
      /got both/,
    );
  });

  it("refuses a connection string that is not a postgres URL", () => {
    expect(() => new PostgresSessionStore({ connectionString: "mysql://h/db" })).toThrow(
      /must start with postgres:\/\/ or postgresql:\/\//,
    );
  });

  it("accepts the postgresql:// spelling", () => {
    expect(() => new PostgresSessionStore({ connectionString: "postgresql://h/db" })).not.toThrow();
  });
});

describe("schema names", () => {
  it("quotes a valid name", () => {
    expect(quoteSchemaName("loopclaw_state")).toBe('"loopclaw_state"');
  });

  it("accepts a name of exactly 63 bytes", () => {
    expect(() => quoteSchemaName(`a${"b".repeat(62)}`)).not.toThrow();
  });

  it.each([
    ["empty", ""],
    ["64 bytes", `a${"b".repeat(63)}`],
    ["uppercase", "LoopZero"],
    ["leading digit", "1schema"],
    ["quote injection", 'x"; DROP SCHEMA public; --'],
    ["reserved pg_ prefix", "pg_custom"],
  ])("refuses %s with a ConfigurationError", (_label, name) => {
    expect(() => quoteSchemaName(name)).toThrow(ConfigurationError);
  });

  it("is validated when the store is built, before any connection", () => {
    expect(
      () => new PostgresSessionStore({ connectionString: "postgres://h/db", schemaName: "Bad" }),
    ).toThrow(/invalid PostgreSQL schema name "Bad"/);
  });
});

describe("advisory lock keys", () => {
  it("is a stable signed 64-bit decimal for the same inputs", () => {
    const key = advisoryLockKey("loopzero", "lease", "agent-1");
    expect(key).toBe(advisoryLockKey("loopzero", "lease", "agent-1"));
    const value = BigInt(key);
    expect(value >= -(2n ** 63n) && value < 2n ** 63n).toBe(true);
  });

  it("differs by schema, by purpose and by agent", () => {
    const keys = new Set([
      advisoryLockKey("loopzero", "lease", "agent-1"),
      advisoryLockKey("other", "lease", "agent-1"),
      advisoryLockKey("loopzero", "append", "agent-1"),
      advisoryLockKey("loopzero", "lease", "agent-2"),
    ]);
    expect(keys.size).toBe(4);
  });
});

describe("PostgresStorageError", () => {
  it("is retryable for a refused socket", () => {
    const err = new PostgresStorageError(
      "readRecords",
      "s",
      Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
      "a",
    );
    expect(err.isRetryable).toBe(true);
    expect(err.message).toBe('PostgreSQL readRecords failed on schema "s" for agent "a": refused');
  });

  it("is retryable for SQLSTATE class 08 (connection exception)", () => {
    const err = new PostgresStorageError(
      "appendRecords",
      "s",
      Object.assign(new Error("gone"), { code: "08006" }),
    );
    expect(err.isRetryable).toBe(true);
  });

  it("is not retryable for a statement error such as a missing table", () => {
    const err = new PostgresStorageError(
      "readRecords",
      "s",
      Object.assign(new Error("no table"), { code: "42P01" }),
    );
    expect(err.isRetryable).toBe(false);
  });
});
