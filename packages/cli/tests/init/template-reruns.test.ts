/**
 * A scaffolded project must survive being run twice (#193).
 *
 * Agents persist under the project's `.loopzero/`, and `Agent.create` refuses an id that is already
 * registered. Templates that created an agent with a fixed id worked once and then failed every
 * later run with `Agent "<id>" already exists`.
 *
 * The case scaffolds a template inside this package, so `loopzero-sdk` resolves to the workspace
 * build, and runs its entry twice through the dev runner's TypeScript hooks with no provider key in
 * the environment. Without a key the first run stops at the provider error; the second run must stop
 * at the same place instead of at the registry.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { scaffold } from "../../src/init/scaffold.js";

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const hooks = pathToFileURL(join(packageRoot, "src", "dev", "ts-hooks.ts")).href;

let parent: string;
let home: string;
beforeEach(() => {
  parent = mkdtempSync(join(packageRoot, ".template-rerun-"));
  home = mkdtempSync(join(tmpdir(), "lz-rerun-home-"));
});
afterEach(() => {
  rmSync(parent, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

/** Run the scaffolded entry once with no provider key and return what it printed on stderr. */
function runEntry(project: string): string {
  const result = spawnSync(
    process.execPath,
    ["--import", hooks, join(project, "src", "index.ts"), "Translate to French: hi"],
    {
      cwd: project,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: home },
      timeout: 60_000,
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  return result.stderr;
}

/**
 * Two cold Node processes that each load the whole SDK through the TypeScript hooks: about 3 s
 * apiece alone, and several times that while other suites share the CPU.
 */
const TWO_SDK_RUNS_MS = 60_000;

describe("scaffolded entries run twice (#193)", () => {
  // multi-agent is the template whose only dependency is loopzero-sdk, so it runs here unchanged.
  // rag-agent and workflow-automation had the same fixed-id defect but import packages this
  // workspace does not install, and workflow-automation keeps a scheduler running; both were
  // checked twice by hand in a scaffolded project.
  it(
    "multi-agent: the second run fails like the first, at the missing provider key",
    async () => {
      const { destAbs } = await scaffold({
        projectName: "p",
        template: "multi-agent",
        cwd: parent,
      });

      const first = runEntry(destAbs);
      const second = runEntry(destAbs);

      expect(first).toContain("No provider client could be resolved");
      expect(second).not.toContain("already exists");
      expect(second).toContain("No provider client could be resolved");
    },
    TWO_SDK_RUNS_MS,
  );
});
