/**
 * The user level of subagent definitions: `<userRoot>/agents/*.md`, read when the user source is
 * granted (`settingSources: ["user"]` on the loader, `local.settingSources` naming `"user"` or
 * `"all"` on an agent), the same grant `mcp.json` already takes.
 *
 * `LOOPZERO_HOME` points at a directory of its own here, apart from the `HOME` the shared setup
 * sandboxes, so a reader that joined `os.homedir()` by hand instead of calling `userRoot()` would
 * find nothing and fail these tests.
 */

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { Agent } from "../src/agent.js";
import { discoverSubagents } from "../src/subagents-loader.js";
import { removeTempDirRobust } from "./helpers/temp-workspace.js";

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
  cwd = await tempDir("loopzero-user-agents-project-");
  userHome = await tempDir("loopzero-user-agents-home-");
  vi.stubEnv("LOOPZERO_HOME", userHome);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function agentFile(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\nYou are ${name}.\n`;
}

async function writeUserAgent(file: string, content: string): Promise<void> {
  await mkdir(join(userHome, "agents"), { recursive: true });
  await writeFile(join(userHome, "agents", file), content);
}

async function writeProjectAgent(file: string, content: string): Promise<void> {
  await mkdir(join(cwd, ".loopzero", "agents"), { recursive: true });
  await writeFile(join(cwd, ".loopzero", "agents", file), content);
}

describe("discoverSubagents with the user source", () => {
  it("reads a definition from the user agents directory", async () => {
    await writeUserAgent("reviewer.md", agentFile("reviewer", "from the user"));

    const found = await discoverSubagents(cwd, { settingSources: ["user"] });

    expect(found.reviewer?.description).toBe("from the user");
  });

  it("keeps the project definition when both levels declare the same name", async () => {
    await writeUserAgent("reviewer.md", agentFile("reviewer", "from the user"));
    await writeProjectAgent("reviewer.md", agentFile("reviewer", "from the project"));

    const found = await discoverSubagents(cwd, { settingSources: ["project", "user"] });

    expect(found.reviewer?.description).toBe("from the project");
  });

  it("does not read the user level by default", async () => {
    await writeUserAgent("reviewer.md", agentFile("reviewer", "from the user"));

    expect(await discoverSubagents(cwd)).toEqual({});
  });

  it("does not parse a JSON file in the user agents directory as a definition", async () => {
    await writeUserAgent("registry.json", '{"agents": {"not-an-agent": {}}}');
    await writeUserAgent("reviewer.md", agentFile("reviewer", "from the user"));

    const found = await discoverSubagents(cwd, { settingSources: ["user"] });

    expect(Object.keys(found)).toEqual(["reviewer"]);
  });
});

describe("Agent.describe reports user-level subagents", () => {
  async function describedSubagents(settingSources: ("project" | "user")[]): Promise<string[]> {
    const agent = await Agent.create({
      apiKey: "loopzero_test_user_level_agents",
      model: { id: "composer-2" },
      local: { cwd, settingSources },
    });
    try {
      const description = await Agent.describe(agent.agentId);
      return description.subagents.map((subagent) => subagent.name);
    } finally {
      await agent[Symbol.asyncDispose]();
    }
  }

  it("lists a user-level subagent when settingSources names user", async () => {
    await writeUserAgent("reviewer.md", agentFile("reviewer", "from the user"));

    expect(await describedSubagents(["user"])).toContain("reviewer");
  });

  it("does not list a user-level subagent when settingSources names only project", async () => {
    await writeUserAgent("reviewer.md", agentFile("reviewer", "from the user"));

    expect(await describedSubagents(["project"])).not.toContain("reviewer");
  });
});

describe("a local agent's delegation set includes user-level subagents", () => {
  type WithResolvedSubagents = {
    resolvedSubagents: Record<string, unknown>;
    reload: () => Promise<void>;
  };

  async function createAgent(settingSources: ("project" | "user")[]) {
    return await Agent.create({
      apiKey: "loopzero_test_user_level_agents",
      model: { id: "composer-2" },
      local: { cwd, settingSources },
    });
  }

  it("resolves a user-level subagent at create when settingSources names user", async () => {
    await writeUserAgent("reviewer.md", agentFile("reviewer", "from the user"));
    const agent = await createAgent(["user"]);
    try {
      const internal = agent as unknown as WithResolvedSubagents;
      expect(Object.keys(internal.resolvedSubagents)).toContain("reviewer");
    } finally {
      await agent[Symbol.asyncDispose]();
    }
  });

  it("resolves a user-level subagent added before a reload", async () => {
    const agent = await createAgent(["user"]);
    try {
      await writeUserAgent("reviewer.md", agentFile("reviewer", "from the user"));
      const internal = agent as unknown as WithResolvedSubagents;
      await internal.reload();
      expect(Object.keys(internal.resolvedSubagents)).toContain("reviewer");
    } finally {
      await agent[Symbol.asyncDispose]();
    }
  });
});
