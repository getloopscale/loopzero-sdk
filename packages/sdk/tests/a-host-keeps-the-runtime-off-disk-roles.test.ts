/**
 * `local.subagentSources` narrows which levels the runtime reads `agents/*.md` from.
 *
 * A host that discovers its roles itself (getloopscale/loopzero#159) grants the user level in
 * `settingSources` for `mcp.json`, and the runtime then merged every user-level role file with the
 * host's inline set. A role the host refused came back from disk and became delegable. With
 * `subagentSources: []` the runtime's roles are exactly the inline ones.
 *
 * `LOOPZERO_HOME` points at a directory of its own, as in `user-level-subagents.test.ts`.
 */

import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { buildChildCreateOptions, type SubAgentSpec } from "../src/a2a/subagent.js";
import { Agent } from "../src/agent.js";
import { ConfigurationError } from "../src/errors.js";
import { resolveInheritedCredentials } from "../src/internal/local-agent/real-local-run-tools.js";
import type { AgentDefinition, AgentOptions, LocalOptions } from "../src/types/agent.js";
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
  cwd = await tempDir("loopzero-subagent-sources-project-");
  userHome = await tempDir("loopzero-subagent-sources-home-");
  vi.stubEnv("LOOPZERO_HOME", userHome);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function agentFile(name: string): string {
  return `---\nname: ${name}\ndescription: ${name} from disk\n---\n\nYou are ${name}.\n`;
}

async function writeAgentFile(dir: string, name: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${name}.md`), agentFile(name));
}

const INLINE: Record<string, AgentDefinition> = {
  planner: { description: "planner from the host", prompt: "You plan." },
};

type CreatedAgent = Awaited<ReturnType<typeof Agent.create>>;

type WithResolvedSubagents = {
  resolvedSubagents: Record<string, unknown>;
  reload: () => Promise<void>;
};

async function withAgent<T>(
  local: Partial<LocalOptions>,
  use: (agent: CreatedAgent) => Promise<T>,
): Promise<T> {
  const agent = await Agent.create({
    apiKey: "loopzero_test_subagent_sources",
    model: { id: "composer-2" },
    agents: INLINE,
    local: { cwd, ...local },
  });
  try {
    return await use(agent);
  } finally {
    await agent[Symbol.asyncDispose]();
  }
}

function resolvedNames(agent: CreatedAgent): string[] {
  return Object.keys((agent as unknown as WithResolvedSubagents).resolvedSubagents).sort();
}

describe("subagentSources: [] keeps the runtime to the host's inline roles", () => {
  it("resolves only the inline roles at create, with user and project files on disk", async () => {
    await writeAgentFile(join(userHome, "agents"), "refused");
    await writeAgentFile(join(cwd, ".loopzero", "agents"), "from-project");

    const names = await withAgent(
      { settingSources: ["user", "project"], subagentSources: [] },
      async (agent) => resolvedNames(agent),
    );

    expect(names).toEqual(["planner"]);
  });

  it("keeps a role written after create out of the set a reload resolves", async () => {
    const names = await withAgent(
      { settingSources: ["user"], subagentSources: [] },
      async (agent) => {
        await writeAgentFile(join(userHome, "agents"), "refused");
        await (agent as unknown as WithResolvedSubagents).reload();
        return resolvedNames(agent);
      },
    );

    expect(names).toEqual(["planner"]);
  });

  it("leaves a disk role out of Agent.describe", async () => {
    await writeAgentFile(join(userHome, "agents"), "refused");

    const described = await withAgent(
      { settingSources: ["user"], subagentSources: [] },
      async (agent) => (await Agent.describe(agent.agentId)).subagents.map((s) => s.name),
    );

    expect(described).toEqual(["planner"]);
  });
});

describe("subagentSources only narrows what settingSources grants", () => {
  it("reads the user level when both name it", async () => {
    await writeAgentFile(join(userHome, "agents"), "reviewer");

    const names = await withAgent(
      { settingSources: ["user", "project"], subagentSources: ["user"] },
      async (agent) => resolvedNames(agent),
    );

    expect(names).toEqual(["planner", "reviewer"]);
  });

  it("does not read the user level when settingSources does not grant it", async () => {
    await writeAgentFile(join(userHome, "agents"), "reviewer");

    const names = await withAgent(
      { settingSources: ["project"], subagentSources: ["user"] },
      async (agent) => resolvedNames(agent),
    );

    expect(names).toEqual(["planner"]);
  });

  it("refuses an entry that names no level, naming the accepted ones", async () => {
    const create = Agent.create({
      apiKey: "loopzero_test_subagent_sources",
      model: { id: "composer-2" },
      local: { cwd, subagentSources: ["users" as never] },
    });

    await expect(create).rejects.toThrow(ConfigurationError);
    await expect(create).rejects.toThrow(/subagentSources.*"users".*project, user/);
  });
});

describe("a delegated child keeps the parent's subagentSources", () => {
  const SPEC = { name: "r", description: "d", instructions: "i" } as SubAgentSpec;

  it("carries it from the parent's options into the inherited credentials", () => {
    const parent = { local: { subagentSources: [] } } as AgentOptions;

    expect(resolveInheritedCredentials(parent, undefined).subagentSources).toEqual([]);
  });

  it("puts it onto the child's local options", () => {
    const child = buildChildCreateOptions(SPEC, { subagentSources: [] });

    expect(child.local?.subagentSources).toEqual([]);
  });
});
