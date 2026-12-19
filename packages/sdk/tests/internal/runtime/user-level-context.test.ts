/**
 * The user level of the context: `<userRoot>/LOOPZERO.md` and `<userRoot>/rules/*.md`, read when
 * `local.settingSources` names `"user"` (or `"all"`), the same grant `mcp.json` already takes.
 *
 * `LOOPZERO_HOME` points at a directory of its own here, apart from the `HOME` the shared setup
 * sandboxes, so a reader that joined `os.homedir()` by hand instead of calling `userRoot()` would
 * find nothing and fail these tests.
 */

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { Agent } from "../../../src/agent.js";
import { FileContextManager } from "../../../src/internal/runtime/context/context-manager.js";
import { removeTempDirRobust } from "../../helpers/temp-workspace.js";

let cwd: string;
let userHome: string;

async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  onTestFinished(async () => {
    await removeTempDirRobust(dir);
  });
  return dir;
}

beforeEach(async () => {
  cwd = await tempDir("loopzero-user-ctx-project-");
  await mkdir(join(cwd, ".git"), { recursive: true });
  userHome = await tempDir("loopzero-user-ctx-home-");
  vi.stubEnv("LOOPZERO_HOME", userHome);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function writeUserFile(relativePath: string, content: string): Promise<void> {
  const path = join(userHome, relativePath);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content);
}

async function writeProjectFile(relativePath: string, content: string): Promise<void> {
  const path = join(cwd, ".loopzero", relativePath);
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content);
}

async function promptText(options: { project: boolean; user: boolean }): Promise<string> {
  const manager = new FileContextManager(cwd, {}, options, []);
  await manager.initialize();
  return manager
    .internalAssemblySnapshot()
    .sources.map((source) => source.content)
    .join("\n");
}

describe("user-level LOOPZERO.md", () => {
  it("reaches the prompt when the user source is granted", async () => {
    await writeUserFile("LOOPZERO.md", "USER-INSTRUCTIONS");

    expect(await promptText({ project: false, user: true })).toContain("USER-INSTRUCTIONS");
  });

  it("is ignored when the user source is not granted", async () => {
    await writeUserFile("LOOPZERO.md", "USER-INSTRUCTIONS");

    expect(await promptText({ project: true, user: false })).not.toContain("USER-INSTRUCTIONS");
  });

  it("comes before the project LOOPZERO.md, which is loaded too", async () => {
    await writeUserFile("LOOPZERO.md", "USER-INSTRUCTIONS");
    await writeProjectFile("LOOPZERO.md", "PROJECT-INSTRUCTIONS");

    const text = await promptText({ project: true, user: true });

    expect(text).toContain("PROJECT-INSTRUCTIONS");
    expect(text.indexOf("USER-INSTRUCTIONS")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("USER-INSTRUCTIONS")).toBeLessThan(text.indexOf("PROJECT-INSTRUCTIONS"));
  });

  it("is reported in the snapshot as a user source with no absolute path", async () => {
    await writeUserFile("LOOPZERO.md", "USER-INSTRUCTIONS");
    const manager = new FileContextManager(cwd, {}, { project: false, user: true }, []);
    await manager.initialize();

    const { sources } = await manager.snapshot();

    expect(sources).toEqual([{ name: "user:LOOPZERO.md", status: "included" }]);
  });
});

describe("user-level rules", () => {
  it("reach the prompt when the user source is granted", async () => {
    await writeUserFile(join("rules", "style.md"), "USER-RULE-STYLE");

    expect(await promptText({ project: false, user: true })).toContain("USER-RULE-STYLE");
  });

  it("are ignored when the user source is not granted", async () => {
    await writeUserFile(join("rules", "style.md"), "USER-RULE-STYLE");

    expect(await promptText({ project: true, user: false })).not.toContain("USER-RULE-STYLE");
  });

  it("give way to a project rule of the same name", async () => {
    await writeUserFile(join("rules", "style.md"), "USER-RULE-STYLE");
    await writeProjectFile(join("rules", "style.md"), "PROJECT-RULE-STYLE");

    const text = await promptText({ project: true, user: true });

    expect(text).toContain("PROJECT-RULE-STYLE");
    expect(text).not.toContain("USER-RULE-STYLE");
  });

  it("are shadowed by a project rule of the same name even while that rule is inactive", async () => {
    await writeUserFile(join("rules", "style.md"), "USER-RULE-STYLE");
    await writeProjectFile(
      join("rules", "style.md"),
      "---\npaths:\n  - src/**/*.ts\n---\nPROJECT-RULE-STYLE",
    );

    expect(await promptText({ project: true, user: true })).not.toContain("USER-RULE-STYLE");
  });

  it("keep a user rule whose name the project does not use", async () => {
    await writeUserFile(join("rules", "tone.md"), "USER-RULE-TONE");
    await writeProjectFile(join("rules", "style.md"), "PROJECT-RULE-STYLE");

    expect(await promptText({ project: true, user: true })).toContain("USER-RULE-TONE");
  });
});

describe("user-level context through Agent.create", () => {
  async function snapshotNames(settingSources: ("project" | "user" | "all")[]): Promise<string[]> {
    const agent = await Agent.create({
      apiKey: "loopzero_test_user_level_context",
      model: { id: "composer-2" },
      local: { cwd, settingSources },
      context: {},
    });
    try {
      const snapshot = await agent.context?.snapshot();
      return (snapshot?.sources ?? []).map((source) => source.name);
    } finally {
      await agent[Symbol.asyncDispose]();
    }
  }

  it("loads the user LOOPZERO.md when settingSources names user", async () => {
    await writeUserFile("LOOPZERO.md", "USER-INSTRUCTIONS");

    expect(await snapshotNames(["user"])).toContain("user:LOOPZERO.md");
  });

  it("loads the user LOOPZERO.md when settingSources names all", async () => {
    await writeUserFile("LOOPZERO.md", "USER-INSTRUCTIONS");

    expect(await snapshotNames(["all"])).toContain("user:LOOPZERO.md");
  });

  it("does not load the user LOOPZERO.md when settingSources names only project", async () => {
    await writeUserFile("LOOPZERO.md", "USER-INSTRUCTIONS");

    expect(await snapshotNames(["project"])).not.toContain("user:LOOPZERO.md");
  });
});
