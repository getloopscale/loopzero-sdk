/**
 * RED tests for T0.1: `legacyStateRoot` (the old cwd-anchored resolver, now a read-only fallback
 * source), `getProfilesRoot`, `displayLoopZeroHome`.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  displayLoopZeroHome,
  getProfilesRoot,
  legacyStateRoot,
} from "../../../src/internal/persistence/paths.js";

describe("legacyStateRoot", () => {
  let originalEnv: string | undefined;

  beforeEach(() => {
    originalEnv = process.env.LOOPZERO_HOME;
    delete process.env.LOOPZERO_HOME;
  });

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.LOOPZERO_HOME;
    else process.env.LOOPZERO_HOME = originalEnv;
  });

  it("returns cwd default when env unset", () => {
    expect(legacyStateRoot("/work/repo")).toBe(join("/work/repo", ".loopzero"));
  });

  it("returns env value when LOOPZERO_HOME set", () => {
    process.env.LOOPZERO_HOME = "/tmp/xyz";
    expect(legacyStateRoot("/work/repo")).toBe("/tmp/xyz");
  });

  it("treats empty string env as unset", () => {
    process.env.LOOPZERO_HOME = "";
    expect(legacyStateRoot("/work/repo")).toBe(join("/work/repo", ".loopzero"));
  });

  it("treats whitespace-only env as unset", () => {
    process.env.LOOPZERO_HOME = "   ";
    expect(legacyStateRoot("/work/repo")).toBe(join("/work/repo", ".loopzero"));
  });

  it("is idempotent — same input yields same output", () => {
    process.env.LOOPZERO_HOME = "/tmp/state";
    const first = legacyStateRoot("/work");
    const second = legacyStateRoot("/work");
    expect(first).toBe(second);
  });
});

describe("getProfilesRoot", () => {
  let originalEnv: string | undefined;

  beforeEach(() => {
    originalEnv = process.env.LOOPZERO_HOME;
  });

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.LOOPZERO_HOME;
    else process.env.LOOPZERO_HOME = originalEnv;
  });

  it("returns ~/.loopzero/profiles regardless of LOOPZERO_HOME", () => {
    process.env.LOOPZERO_HOME = "/tmp/some-override";
    expect(getProfilesRoot()).toBe(join(homedir(), ".loopzero", "profiles"));
  });

  it("returns ~/.loopzero/profiles when LOOPZERO_HOME unset", () => {
    delete process.env.LOOPZERO_HOME;
    expect(getProfilesRoot()).toBe(join(homedir(), ".loopzero", "profiles"));
  });
});

describe("displayLoopZeroHome", () => {
  let originalEnv: string | undefined;

  beforeEach(() => {
    originalEnv = process.env.LOOPZERO_STATE_DIR;
    delete process.env.LOOPZERO_STATE_DIR;
  });

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.LOOPZERO_STATE_DIR;
    else process.env.LOOPZERO_STATE_DIR = originalEnv;
  });

  it("collapses $HOME to ~ when path is under home", () => {
    process.env.LOOPZERO_STATE_DIR = join(homedir(), "state", ".loopzero");
    expect(displayLoopZeroHome("/ignored")).toBe("~/state/.loopzero");
  });

  it("returns ~ alone when path equals home", () => {
    process.env.LOOPZERO_STATE_DIR = homedir();
    expect(displayLoopZeroHome("/ignored")).toBe("~");
  });

  it("shows the default stateRoot under the user root", () => {
    delete process.env.LOOPZERO_STATE_DIR;
    const before = process.env.LOOPZERO_HOME;
    process.env.LOOPZERO_HOME = join(homedir(), ".loopzero");
    try {
      expect(displayLoopZeroHome("/work/repo")).toBe("~/.loopzero/projects/-work-repo");
    } finally {
      if (before === undefined) delete process.env.LOOPZERO_HOME;
      else process.env.LOOPZERO_HOME = before;
    }
  });

  it("returns absolute path unchanged when not under home", () => {
    process.env.LOOPZERO_STATE_DIR = "/var/lib/loopzero";
    expect(displayLoopZeroHome("/ignored")).toBe("/var/lib/loopzero");
  });
});
