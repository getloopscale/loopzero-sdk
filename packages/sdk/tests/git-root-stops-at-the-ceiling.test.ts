/**
 * getloopscale/loopzero-sdk#25: `findGitRoot` walked past the directory a caller meant as the edge,
 * so a `.git` that something else left in the system temp directory turned every temp cwd into one
 * repository. Git itself stops at `GIT_CEILING_DIRECTORIES`, a colon-separated list of absolute
 * paths it does not move up into; `findGitRoot` now honours the same variable.
 */

import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { findGitRoot } from "../src/internal/runtime/context/context-discovery.js";
import { removeTempDirRobustSync } from "./helpers/temp-workspace.js";

function outerRepoWithInnerDir(): { outer: string; ceiling: string; inner: string } {
  const outer = mkdtempSync(join(tmpdir(), "ceiling-repo-"));
  onTestFinished(() => {
    removeTempDirRobustSync(outer);
  });
  mkdirSync(join(outer, ".git"));
  const ceiling = join(outer, "edge");
  const inner = join(ceiling, "project");
  mkdirSync(inner, { recursive: true });
  return { outer, ceiling, inner };
}

describe("findGitRoot and GIT_CEILING_DIRECTORIES", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("finds the repository above a directory when no ceiling is set", () => {
    const { outer, inner } = outerRepoWithInnerDir();
    vi.stubEnv("GIT_CEILING_DIRECTORIES", "");

    expect(findGitRoot(inner)).toBe(outer);
  });

  it("does not move up into a ceiling directory", () => {
    const { ceiling, inner } = outerRepoWithInnerDir();
    vi.stubEnv("GIT_CEILING_DIRECTORIES", `/nonexistent-ceiling:${ceiling}`);

    expect(findGitRoot(inner)).toBeUndefined();
  });

  it("still finds a repository below the ceiling", () => {
    const { ceiling, inner } = outerRepoWithInnerDir();
    mkdirSync(join(inner, ".git"));
    vi.stubEnv("GIT_CEILING_DIRECTORIES", ceiling);

    expect(findGitRoot(inner)).toBe(inner);
  });

  it("ignores a relative entry, as git does", () => {
    const { outer, inner } = outerRepoWithInnerDir();
    vi.stubEnv("GIT_CEILING_DIRECTORIES", "edge");

    expect(findGitRoot(inner)).toBe(outer);
  });
});
