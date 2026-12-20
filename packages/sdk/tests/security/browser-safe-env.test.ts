import { afterEach, describe, expect, it, vi } from "vitest";

import { readEnv } from "../../src/internal/env.js";

describe("readEnv", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the variable when `process` is present", () => {
    vi.stubGlobal("process", { env: { EXAMPLE_FLAG: "value" } });
    expect(readEnv("EXAMPLE_FLAG")).toBe("value");
  });

  it("returns undefined when `process` is absent, instead of throwing", () => {
    vi.stubGlobal("process", undefined);
    expect(() => readEnv("EXAMPLE_FLAG")).not.toThrow();
    expect(readEnv("EXAMPLE_FLAG")).toBeUndefined();
  });

  it("survives a `process` stub with no `env`", () => {
    // Some sandboxes and bundler shims define a stub `process` without `env`.
    vi.stubGlobal("process", {});
    expect(readEnv("EXAMPLE_FLAG")).toBeUndefined();
  });

  it("returns undefined for a variable that is not set", () => {
    vi.stubGlobal("process", { env: {} });
    expect(readEnv("NOT_SET_ANYWHERE")).toBeUndefined();
  });
});

describe("redaction default", () => {
  it("stays ON when the flag cannot be read", async () => {
    // A browser cannot read the flag. That must mean "unset" — never "disabled", or credentials
    // would leak exactly where they are most visible.
    const { redactSecrets } = await import("../../src/internal/security/redact.js");
    const redacted = redactSecrets("token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789");

    expect(redacted).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
  });
});
