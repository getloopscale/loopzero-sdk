/**
 * Point the user-level root at a fresh temporary directory for every test.
 *
 * The SDK keeps memory under `stateRoot(cwd)`, which defaults to `~/.loopzero/projects/<cwd>`. A
 * test that writes memory without this would write into the developer's real home. The same
 * isolation runs in `packages/sdk/vitest.setup.ts`.
 *
 * `LOOPZERO_STATE_DIR` is cleared as well: a value inherited from the shell would send every
 * test's state to one shared directory.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach } from "vitest";

let saved: { home: string | undefined; stateDir: string | undefined; root: string } | undefined;

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "sdk-memory-home-"));
  saved = {
    home: process.env.LOOPZERO_HOME,
    stateDir: process.env.LOOPZERO_STATE_DIR,
    root,
  };
  process.env.LOOPZERO_HOME = root;
  delete process.env.LOOPZERO_STATE_DIR;
});

afterEach(() => {
  if (saved === undefined) return;
  const { home, stateDir, root } = saved;
  saved = undefined;
  if (home === undefined) delete process.env.LOOPZERO_HOME;
  else process.env.LOOPZERO_HOME = home;
  if (stateDir === undefined) delete process.env.LOOPZERO_STATE_DIR;
  else process.env.LOOPZERO_STATE_DIR = stateDir;
  rmSync(root, { recursive: true, force: true });
});
