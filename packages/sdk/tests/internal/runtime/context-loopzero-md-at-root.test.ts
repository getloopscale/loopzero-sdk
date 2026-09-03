/**
 * getloopscale/loopzero-sdk#531 — `LOOPZERO.md` was the only context file that could not live at the
 * project root, and the miss was silent.
 *
 * Every sibling — `AGENTS.md`, `GEMINI.md`, `CLAUDE.md` — is `scope: "git-root-walk"`: found at
 * the root, and from any subdirectory. `LOOPZERO.md` was `scope: "cwd-only"` pointed at
 * `.loopzero/LOOPZERO.md` specifically — a root `LOOPZERO.md` was never read, with no warning that it had
 * been ignored.
 *
 * The fix ADDS a spec rather than moving the existing one — `.loopzero/LOOPZERO.md` keeps working
 * unchanged for every project already using it, and the new root spec's `priority` (55) sits
 * BELOW the existing one (60) so `.loopzero/LOOPZERO.md` is the later, winning source on conflict —
 * the precedence the issue asks for. Sits between `loopzero-context` (50) and `LOOPZERO.md` (60),
 * leaving room on both sides per the numbering discipline `claude-rules`'s own comment records.
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, onTestFinished } from "vitest";

import { DEFAULT_DISCOVERY_SPECS } from "../../../src/internal/runtime/context/context-discovery.js";
import { runDiscovery } from "../../../src/internal/runtime/context/context-discovery-runner.js";
import { removeTempDirRobust } from "../../helpers/temp-workspace.js";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await removeTempDirRobust(d);
});

async function workspace(): Promise<string> {
  const tmp = await mkdtemp(join(tmpdir(), "loopzero-md-root-"));
  dirs.push(tmp);
  onTestFinished(async () => {});
  await mkdir(join(tmp, ".git"), { recursive: true });
  return tmp;
}

describe("LOOPZERO.md at the project root", () => {
  it("is read, the way AGENTS.md/GEMINI.md/CLAUDE.md already are", async () => {
    const tmp = await workspace();
    await writeFile(
      join(tmp, "LOOPZERO.md"),
      'The internal name for the billing service is "Kestrel".',
    );

    const sources = await runDiscovery({ cwd: tmp, maxBytesPerFile: 100_000 });

    const root = sources.find((s) => s.content.includes("Kestrel"));
    expect(root).toBeDefined();
  });

  it("is reachable by walking up from a subdirectory, like its siblings", async () => {
    const tmp = await workspace();
    await writeFile(
      join(tmp, "LOOPZERO.md"),
      'The internal name for the billing service is "Kestrel".',
    );
    const deep = join(tmp, "packages/api/src");
    await mkdir(deep, { recursive: true });

    const sources = await runDiscovery({ cwd: deep, maxBytesPerFile: 100_000 });

    expect(sources.some((s) => s.content.includes("Kestrel"))).toBe(true);
  });

  it("still reads .loopzero/LOOPZERO.md unchanged when no root LOOPZERO.md exists", async () => {
    const tmp = await workspace();
    await mkdir(join(tmp, ".loopzero"), { recursive: true });
    await writeFile(join(tmp, ".loopzero", "LOOPZERO.md"), "legacy location, still works");

    const sources = await runDiscovery({ cwd: tmp, maxBytesPerFile: 100_000 });

    expect(sources.some((s) => s.content.includes("legacy location"))).toBe(true);
  });

  it(".loopzero/LOOPZERO.md wins the merge order when both exist — the requested precedence", async () => {
    const tmp = await workspace();
    await writeFile(join(tmp, "LOOPZERO.md"), "root says X");
    await mkdir(join(tmp, ".loopzero"), { recursive: true });
    await writeFile(join(tmp, ".loopzero", "LOOPZERO.md"), "dot-loopzero says Y");

    const sources = await runDiscovery({ cwd: tmp, maxBytesPerFile: 100_000 });

    const root = sources.find((s) => s.content === "root says X");
    const dotLoopZero = sources.find((s) => s.content === "dot-loopzero says Y");
    expect(root).toBeDefined();
    expect(dotLoopZero).toBeDefined();
    // "later content wins on conflict" (DiscoverySpec docblock) — priority orders the merged
    // prompt ascending, so the winning source has the HIGHER priority number.
    expect(dotLoopZero?.priority).toBeGreaterThan(root?.priority ?? Number.POSITIVE_INFINITY);
  });

  it("registers the new root spec with room on both sides, per this file's numbering discipline", () => {
    const priorities = DEFAULT_DISCOVERY_SPECS.map((s) => s.priority).sort((a, b) => a - b);
    expect(new Set(priorities).size).toBe(priorities.length); // no duplicate priority

    const root = DEFAULT_DISCOVERY_SPECS.find((s) => s.pattern === "LOOPZERO.md");
    const dotLoopZero = DEFAULT_DISCOVERY_SPECS.find((s) => s.pattern === ".loopzero/LOOPZERO.md");
    expect(root).toBeDefined();
    expect(dotLoopZero).toBeDefined();
    expect(root?.scope).toBe("git-root-walk");
    expect(dotLoopZero?.scope).toBe("cwd-only"); // unchanged — no behaviour change for existing files
    expect(dotLoopZero?.priority).toBeGreaterThan(root?.priority ?? 0);
  });
});
