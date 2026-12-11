/**
 * SDK 2.0 docs validation (Phase 9 / T9.1).
 *
 * Verifies the docs artifacts ship with the expected structure:
 *   - satellite READMEs (sdk-cache, sdk-tools) self-describe their package.
 *   - Both sdk-cache and sdk-tools READMEs reference their package name.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "..", "..", "..");
const packagesDir = join(repoRoot, "packages");

describe("SDK 2.0 docs (Phase 9 / T9.1)", () => {
  // NOTE: the docs/migration/1-x-to-2-0.md validation tests were removed when the
  // docs/ set was trimmed to 3 files (code is the documentation; the 1.x→2.0
  // migration lives in git history + CHANGELOG). The codemod itself
  // (loopzero-codemod-sdk-2-0) is still tested by its own package suite.

  it("test_sdk_cache_readme_self_describes", () => {
    const readme = join(packagesDir, "sdk-cache", "README.md");
    expect(existsSync(readme)).toBe(true);
    const content = readFileSync(readme, "utf-8");
    expect(content).toContain("loopzero-sdk-cache");
    expect(content).toContain("Cache.semantic");
  });

  it("test_sdk_tools_readme_self_describes", () => {
    const readme = join(packagesDir, "sdk-tools", "README.md");
    expect(existsSync(readme)).toBe(true);
    const content = readFileSync(readme, "utf-8");
    expect(content).toContain("loopzero-sdk-tools");
    expect(content).toContain("createReadFileTool");
  });
});
