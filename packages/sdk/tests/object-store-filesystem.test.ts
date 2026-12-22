/**
 * `ObjectStoreFilesystem` over an in-memory object store: the filesystem conformance suite, plus
 * the rules only an object store raises (a prefix per root, and a write that loses the race between
 * the mtime check and the put).
 */
import { describe, expect, it } from "vitest";

import {
  FileNotFoundError,
  type ObjectInfo,
  type ObjectListing,
  type ObjectStoreClient,
  ObjectStoreFilesystem,
  StaleFileError,
} from "../src/filesystem/index.js";
import { filesystemBackendConformanceCases } from "../src/testing/index.js";

interface StoredObject {
  readonly body: Uint8Array;
  readonly info: ObjectInfo;
}

/** A bucket in a Map, with versions that change on every write, like an ETag. */
class MemoryBucket implements ObjectStoreClient {
  readonly objects = new Map<string, StoredObject>();
  private clock = 1_700_000_000_000;
  private versions = 0;
  /** Runs once, after the next `head`, to simulate a writer that slips in. */
  afterNextHead: (() => void) | undefined;

  async head(key: string): Promise<ObjectInfo | undefined> {
    const info = this.objects.get(key)?.info;
    const hook = this.afterNextHead;
    this.afterNextHead = undefined;
    hook?.();
    return info;
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    const stored = this.objects.get(key);
    return stored === undefined ? undefined : new Uint8Array(stored.body);
  }

  async put(
    key: string,
    body: Uint8Array,
    options: { readonly mtimeMs: number; readonly ifMatch?: string },
  ): Promise<ObjectInfo | "precondition_failed"> {
    if (options.ifMatch !== undefined && this.objects.get(key)?.info.version !== options.ifMatch) {
      return "precondition_failed";
    }
    return this.store(key, body, options.mtimeMs);
  }

  /** Stores the object; with no `mtimeMs` it stands for a tool that keeps none. */
  store(key: string, body: Uint8Array, mtimeMs?: number): ObjectInfo {
    this.clock += 1000;
    this.versions += 1;
    const info = {
      size: body.length,
      lastModifiedMs: mtimeMs ?? this.clock,
      version: `v${this.versions}`,
    };
    this.objects.set(key, { body: new Uint8Array(body), info });
    return info;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }

  async list(prefix: string): Promise<ObjectListing> {
    const keys: string[] = [];
    const prefixes = new Set<string>();
    for (const key of this.objects.keys()) {
      if (!key.startsWith(prefix)) continue;
      const rest = key.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash === -1) keys.push(key);
      else prefixes.add(`${prefix}${rest.slice(0, slash + 1)}`);
    }
    return { keys, prefixes: [...prefixes] };
  }
}

const bucket = new MemoryBucket();
let roots = 0;

describe("ObjectStoreFilesystem as a filesystem backend", () => {
  const factory = {
    freshRoot: async () => {
      roots += 1;
      return `case-${roots}/`;
    },
    open: async (root: string, { readOnly }: { readonly readOnly: boolean }) =>
      new ObjectStoreFilesystem({ client: bucket, prefix: root, readOnly }),
  };
  for (const c of filesystemBackendConformanceCases(factory)) it(c.name, c.run);
});

describe("ObjectStoreFilesystem keys", () => {
  it("keeps every file under its prefix", async () => {
    const own = new MemoryBucket();
    const fs = new ObjectStoreFilesystem({ client: own, prefix: "tenants/acme" });

    await fs.writeFile("notes/today.md", "hello");

    expect([...own.objects.keys()]).toEqual(["tenants/acme/notes/today.md"]);
  });

  it("does not see the files of a neighbouring prefix that shares its first letters", async () => {
    const own = new MemoryBucket();
    await new ObjectStoreFilesystem({ client: own, prefix: "acme-two" }).writeFile("a.txt", "x");
    const fs = new ObjectStoreFilesystem({ client: own, prefix: "acme" });

    expect(await fs.list(".")).toEqual([]);
    await expect(fs.readFile("../acme-two/a.txt")).rejects.toMatchObject({
      name: "FilesystemSecurityError",
    });
  });

  it("refuses a path with a control character", async () => {
    const fs = new ObjectStoreFilesystem({ client: new MemoryBucket() });

    await expect(fs.readFile("a\u0000b.txt")).rejects.toMatchObject({
      name: "FilesystemSecurityError",
    });
  });
});

describe("ObjectStoreFilesystem stale writes", () => {
  it("reports a write that lost the race after the mtime check as stale, and keeps the winner", async () => {
    const own = new MemoryBucket();
    const fs = new ObjectStoreFilesystem({ client: own });
    const first = await fs.writeFile("doc.txt", "v1");
    own.afterNextHead = () => own.store("doc.txt", new TextEncoder().encode("other writer"));

    const write = fs.writeFile("doc.txt", "mine", { expectedMtime: first.mtimeMs });

    await expect(write).rejects.toBeInstanceOf(StaleFileError);
    expect(await fs.readFile("doc.txt")).toBe("other writer");
  });

  it("gives two quick writes from two backends their own times, so the older one is stale", async () => {
    const own = new MemoryBucket();
    const fs = new ObjectStoreFilesystem({ client: own });
    const other = new ObjectStoreFilesystem({ client: own });
    const first = await fs.writeFile("doc.txt", "v1");
    const second = await other.writeFile("doc.txt", "v2");

    const write = fs.writeFile("doc.txt", "mine", { expectedMtime: first.mtimeMs });

    expect(second.mtimeMs).not.toBe(first.mtimeMs);
    await expect(write).rejects.toBeInstanceOf(StaleFileError);
  });

  it("writes a new file whatever expectedMtime says", async () => {
    const fs = new ObjectStoreFilesystem({ client: new MemoryBucket() });

    await fs.writeFile("fresh.txt", "new", { expectedMtime: 123 });

    expect(await fs.readFile("fresh.txt")).toBe("new");
  });
});

describe("ObjectStoreFilesystem failures", () => {
  it("wraps a client failure in FilesystemError with the path", async () => {
    const broken = new MemoryBucket();
    broken.get = async () => {
      throw new Error("connection reset");
    };
    const fs = new ObjectStoreFilesystem({ client: broken });

    await expect(fs.readFile("a.txt")).rejects.toMatchObject({
      name: "FilesystemError",
      path: "a.txt",
      message: expect.stringContaining("connection reset"),
    });
  });

  it("lists a file path as an error, not as an empty directory", async () => {
    const fs = new ObjectStoreFilesystem({ client: new MemoryBucket() });
    await fs.writeFile("plain.txt", "x");

    await expect(fs.list("plain.txt")).rejects.toMatchObject({ name: "FilesystemError" });
    await expect(fs.list("nothing")).rejects.toBeInstanceOf(FileNotFoundError);
  });
});
