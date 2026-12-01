/**
 * `apply_patch` with an injected `filesystem` provider: every read, existence check, write, delete
 * and move goes through the backend, the local disk is never touched, and confinement, atomicity
 * and the capability check hold whichever backend is configured.
 */
import {
  type FilesystemBackend,
  FilesystemUnsupportedOperationError,
} from "loopzero-sdk/filesystem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createApplyPatchTool } from "../src/apply-patch.js";
import {
  DeleteOnlyFilesystem,
  FourMethodFilesystem,
  MemoryFilesystem,
} from "./memory-filesystem.js";
import { textHandler } from "./text-handler.js";

const diskCalls = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (importOriginal) => {
  const { recordingModule } = await import("./disk-access-recorder.js");
  return recordingModule(await importOriginal<object>(), "fs", diskCalls);
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const { recordingModule } = await import("./disk-access-recorder.js");
  return recordingModule(await importOriginal<object>(), "fs/promises", diskCalls);
});

/** A root that does not exist on this machine: a tool that read or wrote the disk would fail. */
const PROJECT_ROOT = "/nonexistent-loopzero-apply-patch-root";

const wrap = (body: string) => `*** Begin Patch\n${body}\n*** End Patch`;

const run = async (
  filesystem: FilesystemBackend | (() => FilesystemBackend),
  patch: string,
  extra: { baseDir?: string } = {},
) =>
  JSON.parse(
    await textHandler(createApplyPatchTool({ projectRoot: PROJECT_ROOT, filesystem, ...extra }))({
      patch,
    }),
  ) as Record<string, unknown>;

beforeEach(() => {
  diskCalls.length = 0;
});

describe("apply_patch through an injected filesystem backend", () => {
  it("adds, updates, deletes and renames files entirely through the backend", async () => {
    const fs = new MemoryFilesystem({
      "src/keep.ts": "export const value = 1;\n",
      "src/old.ts": "export const old = true;\n",
      "src/move-me.ts": 'export const where = "src";\n',
    });
    const patch = wrap(
      [
        "*** Add File: src/new.ts",
        "+export const added = true;",
        "*** Update File: src/keep.ts",
        "@@",
        "-export const value = 1;",
        "+export const value = 2;",
        "*** Delete File: src/old.ts",
        "*** Update File: src/move-me.ts",
        "*** Move to: lib/moved.ts",
        "@@",
        '-export const where = "src";',
        '+export const where = "lib";',
      ].join("\n"),
    );

    const result = await run(fs, patch);

    expect(result).toEqual({
      ok: true,
      files_patched: ["src/new.ts", "src/keep.ts", "src/old.ts", "lib/moved.ts"],
    });
    expect(Object.fromEntries([...fs.files.keys()].map((k) => [k, fs.text(k)]))).toEqual({
      "src/new.ts": "export const added = true;\n",
      "src/keep.ts": "export const value = 2;\n",
      "lib/moved.ts": 'export const where = "lib";\n',
    });
    expect(fs.mutations()).toEqual([
      "writeFile:src/new.ts",
      "writeFile:src/keep.ts",
      "deleteFile:src/old.ts",
      "rename:src/move-me.ts->lib/moved.ts",
      "writeFile:lib/moved.ts",
    ]);
    expect(diskCalls).toEqual([]);
  });

  it("anchors model paths at baseDir and hands the backend paths relative to projectRoot", async () => {
    const fs = new MemoryFilesystem();

    const result = await run(fs, wrap("*** Add File: a.ts\n+x"), {
      baseDir: `${PROJECT_ROOT}/pkg`,
    });

    expect(result).toEqual({ ok: true, files_patched: ["a.ts"] });
    expect(fs.text("pkg/a.ts")).toBe("x\n");
  });

  it("refuses a path that escapes projectRoot before the backend is reached", async () => {
    const fs = new MemoryFilesystem();

    const result = await run(fs, wrap("*** Add File: ../outside.ts\n+x"));

    expect(result).toEqual({ ok: false, error: "path_traversal", path: "../outside.ts" });
    expect(fs.calls).toEqual([]);
  });

  it("refuses a forbidden segment at any depth before the backend is reached", async () => {
    const fs = new MemoryFilesystem();

    const result = await run(fs, wrap("*** Add File: pkg/.env\n+SECRET=1"));

    expect(result).toEqual({ ok: false, error: "forbidden_path", path: "pkg/.env" });
    expect(fs.calls).toEqual([]);
  });

  it("maps the backend's own boundary refusal to path_traversal with zero writes", async () => {
    const fs = new MemoryFilesystem({ "a.ts": "a\n" }, { refusedPaths: ["link/x.ts"] });
    const patch = wrap("*** Update File: a.ts\n@@\n-a\n+A\n*** Add File: link/x.ts\n+x");

    const result = await run(fs, patch);

    expect(result).toEqual({ ok: false, error: "path_traversal", path: "link/x.ts" });
    expect(fs.mutations()).toEqual([]);
    expect(fs.text("a.ts")).toBe("a\n");
  });

  it("aborts with zero backend mutations when a later hunk's context does not match", async () => {
    const fs = new MemoryFilesystem({ "a.ts": "keep\n", "b.ts": "real\n", "c.ts": "c\n" });
    const patch = wrap(
      "*** Delete File: c.ts\n*** Update File: a.ts\n@@\n-keep\n+CHANGED\n" +
        "*** Update File: b.ts\n@@\n-does-not-exist\n+x",
    );

    const result = await run(fs, patch);

    expect(result).toMatchObject({ ok: false, error: "patch_failed", path: "b.ts" });
    expect(fs.mutations()).toEqual([]);
  });

  it("reports not_found for a Delete of a file the backend does not have", async () => {
    const fs = new MemoryFilesystem();

    const result = await run(fs, wrap("*** Delete File: ghost.ts"));

    expect(result).toEqual({ ok: false, error: "not_found", path: "ghost.ts" });
    expect(fs.mutations()).toEqual([]);
  });

  it("reports file_exists for an Add over a file the backend already has", async () => {
    const fs = new MemoryFilesystem({ "a.ts": "a\n" });

    const result = await run(fs, wrap("*** Add File: a.ts\n+b"));

    expect(result).toEqual({ ok: false, error: "file_exists", path: "a.ts" });
    expect(fs.text("a.ts")).toBe("a\n");
  });

  it("refuses the whole patch as read_only on a read-only backend, reading nothing", async () => {
    const fs = new MemoryFilesystem({ "a.ts": "a\n" }, { readOnly: true });

    const result = await run(fs, wrap("*** Update File: a.ts\n@@\n-a\n+A"));

    expect(result).toEqual({ ok: false, error: "read_only" });
    expect(fs.calls).toEqual([]);
  });

  it("fails construction with FilesystemUnsupportedOperationError naming deleteFile", () => {
    let caught: unknown;
    try {
      createApplyPatchTool({ projectRoot: PROJECT_ROOT, filesystem: new FourMethodFilesystem() });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(FilesystemUnsupportedOperationError);
    expect((caught as FilesystemUnsupportedOperationError).operation).toBe("deleteFile");
    expect((caught as FilesystemUnsupportedOperationError).consumer).toBe("apply_patch");
  });

  it("fails the call before reading anything when a resolver returns a backend without rename", async () => {
    const fs = new DeleteOnlyFilesystem();
    const tool = createApplyPatchTool({ projectRoot: PROJECT_ROOT, filesystem: () => fs });

    const call = textHandler(tool)({ patch: wrap("*** Add File: a.ts\n+x") });

    await expect(call).rejects.toMatchObject({
      name: "FilesystemUnsupportedOperationError",
      operation: "rename",
      backendName: "DeleteOnlyFilesystem",
    });
    expect(fs.calls).toEqual([]);
  });

  it("resolves a per-request backend on every call", async () => {
    const backends = [new MemoryFilesystem(), new MemoryFilesystem()];
    let next = 0;
    const tool = createApplyPatchTool({
      projectRoot: PROJECT_ROOT,
      filesystem: () => backends[next++] as MemoryFilesystem,
    });

    await textHandler(tool)({ patch: wrap("*** Add File: one.ts\n+1") });
    await textHandler(tool)({ patch: wrap("*** Add File: two.ts\n+2") });

    expect([...(backends[0] as MemoryFilesystem).files.keys()]).toEqual(["one.ts"]);
    expect([...(backends[1] as MemoryFilesystem).files.keys()]).toEqual(["two.ts"]);
  });
});
