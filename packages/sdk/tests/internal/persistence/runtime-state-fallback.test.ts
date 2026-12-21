/**
 * Each store that moved to `stateRoot(cwd)`: where it writes, and how it treats a file left at the
 * old location by an earlier version.
 *
 * The contract for one minor version: when the new file is absent and the old one exists, the store
 * READS the old one and the process warns once, naming both paths and `loopzero migrate layout`.
 * Nothing is ever written to the old location and nothing is moved. When both exist, the new one
 * wins and nothing is said.
 *
 * The old location is `<cwd>/.loopzero` for every store here except where an earlier version honoured
 * `LOOPZERO_HOME` for it (the credential pool and the active personality), whose old location is that
 * variable's value itself.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { loadCredentialPoolStore } from "../../../src/internal/llm/credential-pool-store.js";
import {
  appendFactToMarkdown,
  readFactsFromMarkdown,
} from "../../../src/internal/memory/storage/markdown-store.js";
import { resolveMemoryRoot } from "../../../src/internal/memory/storage/memory-root.js";
import { _resetLegacyStateWarning } from "../../../src/internal/persistence/legacy-state.js";
import { listSessions } from "../../../src/internal/persistence/list-sessions.js";
import { stateRoot, userRoot } from "../../../src/internal/persistence/paths.js";
import {
  sessionUuidFor,
  transcriptPath,
} from "../../../src/internal/persistence/session-transcript.js";
import { PersonalityStore } from "../../../src/internal/personality/store.js";
import {
  loadRegistry,
  saveRegistry,
} from "../../../src/internal/runtime/registry/agent-registry-store.js";
import { removeTempDirRobust } from "../../helpers/temp-workspace.js";

let cwd: string;
let saved: { home: string | undefined; state: string | undefined };
let warnings: string[];

beforeEach(() => {
  saved = { home: process.env.LOOPZERO_HOME, state: process.env.LOOPZERO_STATE_DIR };
  cwd = mkdtempSync(join(tmpdir(), "lz-state-project-"));
  // A user root of its own, so the default stateRoot is observable and disposable.
  process.env.LOOPZERO_HOME = mkdtempSync(join(tmpdir(), "lz-state-user-"));
  delete process.env.LOOPZERO_STATE_DIR;
  _resetLegacyStateWarning();
  warnings = [];
  const write = process.stderr.write.bind(process.stderr);
  vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown, ...rest: unknown[]) => {
    const text = String(chunk);
    if (text.includes("loopzero migrate layout")) {
      warnings.push(text);
      return true;
    }
    return (write as (c: unknown, ...r: unknown[]) => boolean)(chunk, ...rest);
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  const userDir = process.env.LOOPZERO_HOME;
  if (saved.home === undefined) delete process.env.LOOPZERO_HOME;
  else process.env.LOOPZERO_HOME = saved.home;
  if (saved.state === undefined) delete process.env.LOOPZERO_STATE_DIR;
  else process.env.LOOPZERO_STATE_DIR = saved.state;
  await removeTempDirRobust(cwd);
  if (userDir !== undefined) await removeTempDirRobust(userDir);
});

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value));
}

function serializedAgent(agentId: string): Record<string, unknown> {
  return {
    agentId,
    runtime: "local",
    createdAt: 1,
    lastModified: 1,
    archived: false,
    options: {},
  };
}

function registryFile(agentId: string): unknown {
  return { _schemaVersion: 1, data: { [agentId]: serializedAgent(agentId) } };
}

function poolFile(provider: string): unknown {
  return {
    _schemaVersion: 1,
    data: { pools: { [provider]: { provider, strategy: "fill_first", entries: [] } } },
  };
}

describe("agent registry", () => {
  const relative = join("agents", "registry.json");

  it("writes under stateRoot and never creates <cwd>/.loopzero", async () => {
    await saveRegistry(cwd, {});
    expect(existsSync(join(stateRoot(cwd), relative))).toBe(true);
    expect(existsSync(join(cwd, ".loopzero"))).toBe(false);
  });

  it("reads the old <cwd>/.loopzero file when the new one is absent, and warns once", async () => {
    const legacy = join(cwd, ".loopzero", relative);
    writeJson(legacy, registryFile("old-agent"));

    expect(Object.keys(await loadRegistry(cwd))).toEqual(["old-agent"]);
    expect(Object.keys(await loadRegistry(cwd))).toEqual(["old-agent"]);

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(legacy);
    expect(warnings[0]).toContain(join(stateRoot(cwd), relative));
  });

  it("saves the state it read from the old file to the new location only", async () => {
    const legacy = join(cwd, ".loopzero", relative);
    writeJson(legacy, registryFile("old-agent"));
    const before = readFileSync(legacy, "utf8");

    await saveRegistry(cwd, {});

    expect(readFileSync(legacy, "utf8")).toBe(before);
    expect(existsSync(join(stateRoot(cwd), relative))).toBe(true);
  });

  it("prefers the new file when both exist, without a warning", async () => {
    writeJson(join(cwd, ".loopzero", relative), registryFile("old-agent"));
    writeJson(join(stateRoot(cwd), relative), registryFile("new-agent"));

    expect(Object.keys(await loadRegistry(cwd))).toEqual(["new-agent"]);
    expect(warnings).toHaveLength(0);
  });
});

describe("credential pool", () => {
  it("reads the old LOOPZERO_HOME file when the new one is absent, and warns once", async () => {
    const legacy = join(userRoot(), "credential-pool.json");
    writeJson(legacy, poolFile("openrouter"));

    expect([...(await loadCredentialPoolStore(cwd)).keys()]).toEqual(["openrouter"]);
    await loadCredentialPoolStore(cwd);

    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(legacy);
    expect(warnings[0]).toContain(join(stateRoot(cwd), "credential-pool.json"));
  });

  it("reads the old <cwd>/.loopzero file when LOOPZERO_HOME is unset", async () => {
    delete process.env.LOOPZERO_HOME;
    writeJson(join(cwd, ".loopzero", "credential-pool.json"), poolFile("anthropic"));

    expect([...(await loadCredentialPoolStore(cwd)).keys()]).toEqual(["anthropic"]);
    expect(warnings).toHaveLength(1);
  });

  it("prefers the new file when both exist, without a warning", async () => {
    writeJson(join(userRoot(), "credential-pool.json"), poolFile("old"));
    writeJson(join(stateRoot(cwd), "credential-pool.json"), poolFile("new"));

    expect([...(await loadCredentialPoolStore(cwd)).keys()]).toEqual(["new"]);
    expect(warnings).toHaveLength(0);
  });
});

describe("active personality", () => {
  it("persists under stateRoot", async () => {
    const store = new PersonalityStore(cwd);
    await store.setActive("a1", "coder", { save: true });
    const saved = JSON.parse(readFileSync(join(stateRoot(cwd), "personality.json"), "utf8"));
    expect(saved.agents).toEqual({ a1: "coder" });
    expect(existsSync(join(cwd, ".loopzero"))).toBe(false);
  });

  it("hydrates from the old file and keeps its entries on the next save, writing only the new one", async () => {
    const legacy = join(userRoot(), "personality.json");
    writeJson(legacy, { version: 1, agents: { a1: "coder" } });

    const store = new PersonalityStore(cwd);
    await store.hydrate("a1");
    expect(store.active("a1")).toBe("coder");

    await store.setActive("a2", "reviewer", { save: true });
    const next = JSON.parse(readFileSync(join(stateRoot(cwd), "personality.json"), "utf8"));
    expect(next.agents).toEqual({ a1: "coder", a2: "reviewer" });
    expect(JSON.parse(readFileSync(legacy, "utf8")).agents).toEqual({ a1: "coder" });
    expect(warnings).toHaveLength(1);
  });

  it("prefers the new file when both exist, without a warning", async () => {
    writeJson(join(userRoot(), "personality.json"), { version: 1, agents: { a1: "old" } });
    writeJson(join(stateRoot(cwd), "personality.json"), { version: 1, agents: { a1: "new" } });

    const store = new PersonalityStore(cwd);
    await store.hydrate("a1");
    expect(store.active("a1")).toBe("new");
    expect(warnings).toHaveLength(0);
  });
});

describe("memory", () => {
  it("defaults the write root to <stateRoot>/memory", async () => {
    expect(resolveMemoryRoot(cwd)).toBe(join(stateRoot(cwd), "memory"));
    await appendFactToMarkdown(cwd, { text: "the build uses turbo" });
    expect(await readFactsFromMarkdown(cwd)).toEqual([
      expect.objectContaining({ text: "the build uses turbo" }),
    ]);
    expect(existsSync(join(cwd, ".loopzero"))).toBe(false);
  });

  it("still reads facts from the old <cwd>/.loopzero/memory, and warns once", async () => {
    const legacy = join(cwd, ".loopzero", "memory");
    await appendFactToMarkdown(cwd, { text: "recorded before the move" }, legacy);

    const texts = (await readFactsFromMarkdown(cwd)).map((f) => f.text);
    await readFactsFromMarkdown(cwd);

    expect(texts).toEqual(["recorded before the move"]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(legacy);
    expect(warnings[0]).toContain(join(stateRoot(cwd), "memory"));
  });

  it("reads both stores once the new one exists, new first, without a warning", async () => {
    await appendFactToMarkdown(cwd, { text: "old fact" }, join(cwd, ".loopzero", "memory"));
    await appendFactToMarkdown(cwd, { text: "new fact" });

    const texts = (await readFactsFromMarkdown(cwd)).map((f) => f.text);
    expect(texts).toEqual(["new fact", "old fact"]);
    expect(warnings).toHaveLength(0);
  });

  it("keeps a per-user partition written before the move readable", async () => {
    const legacy = join(cwd, ".loopzero", "memory", "users", "ada");
    await appendFactToMarkdown(cwd, { text: "ada likes tabs" }, legacy);

    const texts = (await readFactsFromMarkdown(cwd, { userId: "ada" })).map((f) => f.text);
    expect(texts).toEqual(["ada likes tabs"]);
  });
});

describe("session transcripts", () => {
  it("keep their existing default path, <userRoot>/projects/<encoded cwd>", () => {
    expect(transcriptPath(userRoot(), cwd, "agent-1")).toBe(
      join(stateRoot(cwd), `${sessionUuidFor("agent-1")}.jsonl`),
    );
  });

  it("move to LOOPZERO_STATE_DIR when it is set and the default root is used", () => {
    const stateDir = join(cwd, "ephemeral-state");
    process.env.LOOPZERO_STATE_DIR = stateDir;
    expect(transcriptPath(userRoot(), cwd, "agent-1")).toBe(
      join(stateDir, `${sessionUuidFor("agent-1")}.jsonl`),
    );
  });

  it("leave an explicit session directory alone under LOOPZERO_STATE_DIR", () => {
    process.env.LOOPZERO_STATE_DIR = join(cwd, "ephemeral-state");
    const claudeHome = join(cwd, "claude-home");
    expect(transcriptPath(claudeHome, cwd, "agent-1")).toBe(
      join(
        claudeHome,
        "projects",
        cwd.replace(/[^a-zA-Z0-9]/g, "-"),
        `${sessionUuidFor("agent-1")}.jsonl`,
      ),
    );
  });

  it("are listed from LOOPZERO_STATE_DIR when it is set", async () => {
    const stateDir = join(cwd, "ephemeral-state");
    process.env.LOOPZERO_STATE_DIR = stateDir;
    const file = join(stateDir, `${sessionUuidFor("agent-1")}.jsonl`);
    writeJson(file, { type: "user", sessionId: "agent-1" });

    const listed = await listSessions(cwd);
    expect(listed.map((s) => s.transcript)).toEqual([file]);
  });
});
