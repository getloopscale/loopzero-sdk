/**
 * RED tests for T0.1 — `getLoopZeroHome`, `getProfilesRoot`, `displayLoopZeroHome`.
 */

import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  displayLoopZeroHome,
  getLoopZeroHome,
  getProfilesRoot,
} from "../../../src/internal/persistence/paths.js";

describe("getLoopZeroHome", () => {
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
    expect(getLoopZeroHome("/work/repo")).toBe(join("/work/repo", ".loopzero"));
  });

  it("returns env value when LOOPZERO_HOME set", () => {
    process.env.LOOPZERO_HOME = "/tmp/xyz";
    expect(getLoopZeroHome("/work/repo")).toBe("/tmp/xyz");
  });

  it("treats empty string env as unset", () => {
    process.env.LOOPZERO_HOME = "";
    expect(getLoopZeroHome("/work/repo")).toBe(join("/work/repo", ".loopzero"));
  });

  it("treats whitespace-only env as unset", () => {
    process.env.LOOPZERO_HOME = "   ";
    expect(getLoopZeroHome("/work/repo")).toBe(join("/work/repo", ".loopzero"));
  });

  it("is idempotent — same input yields same output", () => {
    process.env.LOOPZERO_HOME = "/tmp/state";
    const first = getLoopZeroHome("/work");
    const second = getLoopZeroHome("/work");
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
    originalEnv = process.env.LOOPZERO_HOME;
    delete process.env.LOOPZERO_HOME;
  });

  afterEach(() => {
    if (originalEnv === undefined) delete process.env.LOOPZERO_HOME;
    else process.env.LOOPZERO_HOME = originalEnv;
  });

  it("collapses $HOME to ~ when path is under home", () => {
    process.env.LOOPZERO_HOME = join(homedir(), "state", ".loopzero");
    expect(displayLoopZeroHome("/ignored")).toBe("~/state/.loopzero");
  });

  it("returns ~ alone when path equals home", () => {
    process.env.LOOPZERO_HOME = homedir();
    expect(displayLoopZeroHome("/ignored")).toBe("~");
  });

  it("returns absolute path unchanged when not under home", () => {
    process.env.LOOPZERO_HOME = "/var/lib/loopzero";
    expect(displayLoopZeroHome("/ignored")).toBe("/var/lib/loopzero");
  });
});
