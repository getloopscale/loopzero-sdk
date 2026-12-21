/**
 * Where runtime state lives: `userRoot()` and `stateRoot(cwd)`.
 *
 * Runtime state used to land in the project's own `.loopzero/`, beside the files a person writes and
 * commits. It now lives in a per-project directory under the user level, and these two functions are
 * the only answer to "where". The environment is read on every call, so each case sets what it needs.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  encodeProjectDir,
  legacyStateRoot,
  stateRoot,
  userRoot,
} from "../../../src/internal/persistence/paths.js";

let saved: { home: string | undefined; state: string | undefined };

beforeEach(() => {
  saved = { home: process.env.LOOPZERO_HOME, state: process.env.LOOPZERO_STATE_DIR };
  delete process.env.LOOPZERO_HOME;
  delete process.env.LOOPZERO_STATE_DIR;
});

afterEach(() => {
  if (saved.home === undefined) delete process.env.LOOPZERO_HOME;
  else process.env.LOOPZERO_HOME = saved.home;
  if (saved.state === undefined) delete process.env.LOOPZERO_STATE_DIR;
  else process.env.LOOPZERO_STATE_DIR = saved.state;
});

describe("userRoot", () => {
  it("is ~/.loopzero when LOOPZERO_HOME is unset", () => {
    expect(userRoot()).toBe(join(homedir(), ".loopzero"));
  });

  it("is LOOPZERO_HOME, trimmed, when it is set", () => {
    process.env.LOOPZERO_HOME = "  /srv/lz-user  ";
    expect(userRoot()).toBe("/srv/lz-user");
  });

  it("treats a blank LOOPZERO_HOME as unset", () => {
    process.env.LOOPZERO_HOME = "   ";
    expect(userRoot()).toBe(join(homedir(), ".loopzero"));
  });

  it("is not moved by LOOPZERO_STATE_DIR", () => {
    process.env.LOOPZERO_STATE_DIR = "/var/lib/app-state";
    expect(userRoot()).toBe(join(homedir(), ".loopzero"));
  });
});

describe("stateRoot", () => {
  it("is <userRoot>/projects/<encoded cwd> by default", () => {
    expect(stateRoot("/work/my.repo")).toBe(
      join(homedir(), ".loopzero", "projects", "-work-my-repo"),
    );
  });

  it("follows LOOPZERO_HOME, because it sits under the user root", () => {
    process.env.LOOPZERO_HOME = "/srv/lz-user";
    expect(stateRoot("/work/repo")).toBe(join("/srv/lz-user", "projects", "-work-repo"));
  });

  it("uses the same encoding as the session transcripts", () => {
    expect(stateRoot("/a b/c_d")).toBe(join(userRoot(), "projects", encodeProjectDir("/a b/c_d")));
  });

  it("is LOOPZERO_STATE_DIR verbatim when set, whatever the cwd", () => {
    process.env.LOOPZERO_STATE_DIR = " /var/lib/app-state ";
    process.env.LOOPZERO_HOME = "/srv/lz-user";
    expect(stateRoot("/work/one")).toBe("/var/lib/app-state");
    expect(stateRoot("/work/two")).toBe("/var/lib/app-state");
  });

  it("treats a blank LOOPZERO_STATE_DIR as unset", () => {
    process.env.LOOPZERO_STATE_DIR = "  ";
    expect(stateRoot("/work/repo")).toBe(join(homedir(), ".loopzero", "projects", "-work-repo"));
  });

  it("never resolves to the project's own .loopzero", () => {
    expect(stateRoot("/work/repo").startsWith(join("/work/repo", ".loopzero"))).toBe(false);
  });
});

describe("legacyStateRoot (read-only fallback source)", () => {
  it("is <cwd>/.loopzero when LOOPZERO_HOME is unset", () => {
    expect(legacyStateRoot("/work/repo")).toBe(join("/work/repo", ".loopzero"));
  });

  it("is LOOPZERO_HOME itself when set, as the old resolver answered", () => {
    process.env.LOOPZERO_HOME = "/srv/lz-user";
    expect(legacyStateRoot("/work/repo")).toBe("/srv/lz-user");
  });
});
