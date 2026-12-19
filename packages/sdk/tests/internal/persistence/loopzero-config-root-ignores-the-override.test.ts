import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { loopzeroConfigRoot } from "../../../src/internal/persistence/paths.js";

/**
 * `loopzeroConfigRoot` is the resolver the project's configuration readers share: mcp.json,
 * the context dir + context.json, the hooks-root fallback check, and the personality
 * PROJECT_SUBDIR. Before this, each hand-rolled `join(cwd, ".loopzero", ...)`. (registry.json was
 * one of them; it is runtime state and moved to `stateRoot(cwd)`.)
 *
 * The one behaviour a shared resolver must not introduce by accident is exactly the one its own
 * docblock warns about: quietly starting to follow `LOOPZERO_HOME`. That is `stateRoot`'s job,
 * for STATE (sessions, the registry, memory). A project's declared CONFIGURATION is committed to git and
 * belongs to the repository regardless of where an operator points their state directory.
 *
 * This is the regression a consolidation like this one is MOST likely to introduce silently: if a
 * future edit swaps `loopzeroConfigRoot`'s body for `legacyStateRoot`'s (they look interchangeable at
 * a glance: both take `cwd`, both return a directory), every one of the readers picks up the
 * override at once, in a single line, with no caller-side signal that anything changed.
 */
const saved = process.env.LOOPZERO_HOME;
afterEach(() => {
  if (saved === undefined) delete process.env.LOOPZERO_HOME;
  else process.env.LOOPZERO_HOME = saved;
});

describe("loopzeroConfigRoot ignores LOOPZERO_HOME", () => {
  it("resolves under cwd even when the override points elsewhere", () => {
    process.env.LOOPZERO_HOME = "/elsewhere/state";

    expect(loopzeroConfigRoot("/work")).toBe(join("/work", ".loopzero"));
  });

  it("resolves under cwd with no override set", () => {
    delete process.env.LOOPZERO_HOME;

    expect(loopzeroConfigRoot("/work")).toBe(join("/work", ".loopzero"));
  });
});
