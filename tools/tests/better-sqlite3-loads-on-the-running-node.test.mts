import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { readRootFile, ROOT, resolvedVersions } from "./lockfile-versions.mts";

/**
 * Opens an in-memory database with the better-sqlite3 that each consuming package installs, in a
 * child process, on the Node that runs this suite. CI runs it on the engines floor (22.12).
 *
 * better-sqlite3 13 ships prebuilt binaries compiled with `NAPI_VERSION=10`, and Node 22.12
 * implements N-API 9. Node 22.12 does not reject the addon with an error: it crashes with SIGSEGV
 * inside `napi_module_register_by_symbol` on the first `new Database()`. In the SDK suite that
 * call happens in `vitest.setup.ts` (the native bindings preflight), so every vitest fork died
 * before running a test and the only output was "Worker exited unexpectedly", once per file.
 *
 * The child process is what makes the failure readable: an in-process load would kill the worker
 * running this test the same way. A non-zero status or a signal here means the dev install of
 * better-sqlite3 cannot load on this Node, and the version in that package's devDependencies has
 * to change (or the engines floor has to rise) before the suites can run.
 *
 * The lockfile check below covers what the child process cannot see. pnpm runs vitest with
 * NODE_PATH set to `node_modules/.pnpm/node_modules`, so the preflight's probe from the workspace
 * root loads whichever copy pnpm hoisted there. After the dev installs moved to 12, mem0ai still
 * resolved its better-sqlite3 peer to 13.2.0, that copy was the hoisted one, and the workers kept
 * crashing. Any better-sqlite3 13 in the lockfile can end up there, on any Node.
 */

// First better-sqlite3 major whose prebuilt binaries need N-API 10. Node 22.12, the engines
// floor, implements N-API 9. Raise this when the floor moves to a Node with N-API 10 (22.14+).
const FIRST_MAJOR_NEEDING_NAPI_10 = 13;

const CONSUMERS = ["packages/sdk", "packages/sdk-memory", "packages/sdk-peer-integration-tests"];

const OPEN_IN_MEMORY = `
const { createRequire } = require("node:module");
const load = createRequire(process.argv[1] + "/package.json");
const Database = load("better-sqlite3");
const db = new Database(":memory:");
const row = db.prepare("select 1 as one").get();
db.close();
process.stdout.write(JSON.stringify({ one: row.one, version: load("better-sqlite3/package.json").version }));
`;

describe("better-sqlite3 loads on the running Node", () => {
  it.each(CONSUMERS)("%s opens an in-memory database in a child process", (consumer) => {
    const result = spawnSync(process.execPath, ["-e", OPEN_IN_MEMORY, resolve(ROOT, consumer)], {
      encoding: "utf8",
      timeout: 30_000,
    });

    const outcome = {
      node: process.version,
      napi: process.versions.napi,
      status: result.status,
      signal: result.signal,
      stderr: result.stderr.trim().slice(0, 2000),
    };
    expect(outcome, JSON.stringify(outcome)).toMatchObject({ status: 0, signal: null });
    expect(JSON.parse(result.stdout)).toMatchObject({ one: 1 });
  });
});

describe("better-sqlite3 in the lockfile", () => {
  it("resolves no better-sqlite3 that needs a newer N-API than the engines floor has", () => {
    const versions = resolvedVersions(readRootFile("pnpm-lock.yaml"), "better-sqlite3");

    expect(versions.length).toBeGreaterThan(0);
    const tooNew = versions.filter(
      (version) => Number(version.split(".")[0]) >= FIRST_MAJOR_NEEDING_NAPI_10,
    );
    expect(tooNew).toEqual([]);
  });
});

// What consumers install is the published peer range, not the dev install: a consumer on the
// engines floor who takes better-sqlite3 13 crashes the same way (getloopscale/loopzero-sdk#17).
const PUBLISHED_PEERS = ["packages/sdk", "packages/sdk-memory"];

describe("better-sqlite3 in the published peer ranges", () => {
  it.each(PUBLISHED_PEERS)("%s admits no better-sqlite3 major that needs N-API 10", (pkg) => {
    const manifest = JSON.parse(readRootFile(`${pkg}/package.json`)) as {
      peerDependencies?: Record<string, string>;
    };
    const range = manifest.peerDependencies?.["better-sqlite3"];

    expect(range, `${pkg} peerDependencies["better-sqlite3"]`).toBeDefined();
    const majors = (range as string).split("||").map((part) => {
      const match = part.trim().match(/^[\^~]?(\d+)\.\d+\.\d+$/);
      expect(match, `unsupported range shape "${part.trim()}" in ${pkg}`).not.toBeNull();
      return Number((match as RegExpMatchArray)[1]);
    });
    expect(majors.filter((major) => major >= FIRST_MAJOR_NEEDING_NAPI_10)).toEqual([]);
  });
});
