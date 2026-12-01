import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  FileNotFoundError,
  type FileStat,
  FilesystemBackend,
  FilesystemError,
  FilesystemReadOnlyError,
  FilesystemSecurityError,
  FilesystemUnsupportedOperationError,
  LocalFilesystem,
  requireFilesystemOperations,
  supportsFilesystemOperation,
} from "../src/filesystem/index.js";

/** A backend written against the four abstract methods only, as every backend was before the
 *  optional operations existed. It must keep compiling and be reported as lacking them. */
class FourMethodBackend extends FilesystemBackend {
  async readFile(): Promise<string> {
    return "";
  }
  async writeFile(): Promise<FileStat> {
    return { size: 0, mtimeMs: 0, isFile: true, isDirectory: false };
  }
  async stat(): Promise<FileStat> {
    return { size: 0, mtimeMs: 0, isFile: true, isDirectory: false };
  }
  async list(): Promise<string[]> {
    return [];
  }
}

/** A backend that adds one optional operation as an ordinary method. */
class DeleteOnlyBackend extends FourMethodBackend {
  readonly deleted: string[] = [];
  async deleteFile(path: string): Promise<void> {
    this.deleted.push(path);
  }
}

describe("LocalFilesystem optional operations", () => {
  let base: string;

  beforeEach(async () => {
    base = await mkdtemp(join(tmpdir(), "loopzero-fs-ops-"));
  });
  afterEach(async () => {
    await rm(base, { recursive: true, force: true });
  });

  it("implements deleteFile, rename and readFileBytes", () => {
    const fs = new LocalFilesystem({ basePath: base });
    expect(supportsFilesystemOperation(fs, "deleteFile")).toBe(true);
    expect(supportsFilesystemOperation(fs, "rename")).toBe(true);
    expect(supportsFilesystemOperation(fs, "readFileBytes")).toBe(true);
  });

  it("deleteFile removes a file inside the boundary", async () => {
    const fs = new LocalFilesystem({ basePath: base });
    await fs.writeFile("gone.txt", "x");
    requireFilesystemOperations(fs, ["deleteFile"], "test");
    await fs.deleteFile("gone.txt");
    expect(await fs.exists("gone.txt")).toBe(false);
  });

  it("deleteFile of a missing file throws FileNotFoundError naming the path", async () => {
    const fs = new LocalFilesystem({ basePath: base });
    requireFilesystemOperations(fs, ["deleteFile"], "test");
    const err = await fs.deleteFile("absent.txt").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FileNotFoundError);
    expect((err as FileNotFoundError).path).toBe("absent.txt");
  });

  it("deleteFile of a directory throws a typed FilesystemError and keeps it", async () => {
    await mkdir(join(base, "dir"));
    const fs = new LocalFilesystem({ basePath: base });
    requireFilesystemOperations(fs, ["deleteFile"], "test");
    await expect(fs.deleteFile("dir")).rejects.toBeInstanceOf(FilesystemError);
    expect((await stat(join(base, "dir"))).isDirectory()).toBe(true);
  });

  it("deleteFile on a read-only backend throws FilesystemReadOnlyError and keeps the file", async () => {
    await writeFile(join(base, "keep.txt"), "x");
    const fs = new LocalFilesystem({ basePath: base, readOnly: true });
    requireFilesystemOperations(fs, ["deleteFile"], "test");
    await expect(fs.deleteFile("keep.txt")).rejects.toBeInstanceOf(FilesystemReadOnlyError);
    expect(await readFile(join(base, "keep.txt"), "utf-8")).toBe("x");
  });

  it("deleteFile outside the boundary throws FilesystemSecurityError, even when read-only", async () => {
    const fs = new LocalFilesystem({ basePath: base, readOnly: true });
    requireFilesystemOperations(fs, ["deleteFile"], "test");
    await expect(fs.deleteFile("../outside.txt")).rejects.toBeInstanceOf(FilesystemSecurityError);
  });

  it("rename moves a file into a new directory, creating its parents", async () => {
    const fs = new LocalFilesystem({ basePath: base });
    await fs.writeFile("a.txt", "content");
    requireFilesystemOperations(fs, ["rename"], "test");
    await fs.rename("a.txt", "nested/deeper/b.txt");
    expect(await fs.exists("a.txt")).toBe(false);
    expect(await fs.readFile("nested/deeper/b.txt")).toBe("content");
  });

  it("rename replaces a file already at the destination", async () => {
    const fs = new LocalFilesystem({ basePath: base });
    await fs.writeFile("from.txt", "new");
    await fs.writeFile("to.txt", "old");
    requireFilesystemOperations(fs, ["rename"], "test");
    await fs.rename("from.txt", "to.txt");
    expect(await fs.readFile("to.txt")).toBe("new");
  });

  it("rename of a missing source throws FileNotFoundError naming the source and creates nothing", async () => {
    const fs = new LocalFilesystem({ basePath: base });
    requireFilesystemOperations(fs, ["rename"], "test");
    const err = await fs.rename("absent.txt", "made/up.txt").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FileNotFoundError);
    expect((err as FileNotFoundError).path).toBe("absent.txt");
    expect(await fs.exists("made")).toBe(false);
  });

  it("rename with either path outside the boundary throws FilesystemSecurityError", async () => {
    const fs = new LocalFilesystem({ basePath: base });
    await fs.writeFile("in.txt", "x");
    requireFilesystemOperations(fs, ["rename"], "test");
    await expect(fs.rename("in.txt", "../escaped.txt")).rejects.toBeInstanceOf(
      FilesystemSecurityError,
    );
    await expect(fs.rename("../../etc/hosts", "in2.txt")).rejects.toBeInstanceOf(
      FilesystemSecurityError,
    );
    expect(await fs.readFile("in.txt")).toBe("x");
  });

  it("rename through a symlink that escapes the boundary throws FilesystemSecurityError", async () => {
    const outside = await mkdtemp(join(tmpdir(), "loopzero-fs-ops-outside-"));
    try {
      await symlink(outside, join(base, "link"));
      const fs = new LocalFilesystem({ basePath: base });
      await fs.writeFile("in.txt", "x");
      requireFilesystemOperations(fs, ["rename"], "test");
      await expect(fs.rename("in.txt", "link/out.txt")).rejects.toBeInstanceOf(
        FilesystemSecurityError,
      );
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it("rename on a read-only backend throws FilesystemReadOnlyError", async () => {
    await writeFile(join(base, "a.txt"), "x");
    const fs = new LocalFilesystem({ basePath: base, readOnly: true });
    requireFilesystemOperations(fs, ["rename"], "test");
    await expect(fs.rename("a.txt", "b.txt")).rejects.toBeInstanceOf(FilesystemReadOnlyError);
    expect(await readFile(join(base, "a.txt"), "utf-8")).toBe("x");
  });

  it("readFileBytes returns the exact bytes of a binary file, including NUL and invalid UTF-8", async () => {
    const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x0a]);
    await writeFile(join(base, "img.png"), bytes);
    const fs = new LocalFilesystem({ basePath: base, readOnly: true });
    requireFilesystemOperations(fs, ["readFileBytes"], "test");
    expect(Array.from(await fs.readFileBytes("img.png"))).toEqual(Array.from(bytes));
  });

  it("readFileBytes of a missing file throws FileNotFoundError", async () => {
    const fs = new LocalFilesystem({ basePath: base });
    requireFilesystemOperations(fs, ["readFileBytes"], "test");
    await expect(fs.readFileBytes("absent.png")).rejects.toBeInstanceOf(FileNotFoundError);
  });
});

describe("optional-operation capability checks", () => {
  it("a backend with only the four abstract methods supports none of the optional operations", () => {
    const fs = new FourMethodBackend();
    expect(supportsFilesystemOperation(fs, "deleteFile")).toBe(false);
    expect(supportsFilesystemOperation(fs, "rename")).toBe(false);
    expect(supportsFilesystemOperation(fs, "readFileBytes")).toBe(false);
  });

  it("an operation declared as an ordinary method is detected", () => {
    const fs = new DeleteOnlyBackend();
    expect(supportsFilesystemOperation(fs, "deleteFile")).toBe(true);
    expect(supportsFilesystemOperation(fs, "rename")).toBe(false);
  });

  it("requireFilesystemOperations names the first missing operation, the backend and the consumer", () => {
    const fs = new DeleteOnlyBackend();
    let caught: unknown;
    try {
      requireFilesystemOperations(fs, ["deleteFile", "rename", "readFileBytes"], "apply_patch");
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(FilesystemUnsupportedOperationError);
    const err = caught as FilesystemUnsupportedOperationError;
    expect(err.code).toBe("filesystem_unsupported_operation");
    expect(err.operation).toBe("rename");
    expect(err.backendName).toBe("DeleteOnlyBackend");
    expect(err.consumer).toBe("apply_patch");
    expect(err.isRetryable).toBe(false);
    expect(err.message).toContain('"rename"');
    expect(err.message).toContain("DeleteOnlyBackend");
  });

  it("requireFilesystemOperations passes when every operation is present", () => {
    const fs = new DeleteOnlyBackend();
    expect(() => requireFilesystemOperations(fs, ["deleteFile"], "test")).not.toThrow();
  });
});
