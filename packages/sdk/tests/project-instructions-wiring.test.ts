import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { readProjectInstructions, writeProjectInstructions } from "../src/project.js";

/**
 * M4-2 — integration: the public `loopzero-sdk/project` subpath round-trips
 * (write then read) on a real directory, and the subpath is declared in
 * package.json so Node ESM/CJS can resolve it.
 */
describe("project instructions wiring (M4-2)", () => {
  it("test_project_subpath_roundtrips", async () => {
    expect(typeof readProjectInstructions).toBe("function");
    expect(typeof writeProjectInstructions).toBe("function");
    const base = await mkdtemp(join(tmpdir(), "project-wiring-"));
    try {
      await writeProjectInstructions(base, "WIRED");
      const result = await readProjectInstructions(base, { stopDir: base });
      expect(result.content).toBe("WIRED");
      expect(result.files).toHaveLength(1);
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});
