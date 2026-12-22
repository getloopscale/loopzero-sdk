/**
 * ObjectStoreFilesystem: a {@link FilesystemBackend} over a bucket of an object store (S3, GCS,
 * Azure Blob and anything with the same five calls).
 *
 * The path rules, the directory view and the typed errors live here, once, so every object store
 * backend behaves the same way. A backend package supplies an {@link ObjectStoreClient}: the five
 * calls translated to its SDK.
 *
 * @public
 */

import { posix } from "node:path";

import { firstControlCharLabel } from "../internal/security/path-guard.js";

import {
  FileNotFoundError,
  type FileStat,
  FilesystemBackend,
  FilesystemError,
  FilesystemSecurityError,
  StaleFileError,
  type WriteFileOptions,
} from "./types.js";

/** What an object store reports about one object. @public */
export interface ObjectInfo {
  /** Size in bytes. */
  readonly size: number;
  /**
   * Last change, in milliseconds since the epoch: the `mtimeMs` the object was written with when it
   * carries one, else the store's own last-modified time.
   */
  readonly lastModifiedMs: number;
  /**
   * The store's version token for this content (an ETag or a generation). `put` with `ifMatch`
   * applies only while the object still carries it.
   */
  readonly version: string;
}

/** The entries directly under a prefix, split at `/`. @public */
export interface ObjectListing {
  /** Full keys of the objects directly under the prefix. */
  readonly keys: readonly string[];
  /** Full key prefixes, ending in `/`, of the groups below the prefix. */
  readonly prefixes: readonly string[];
}

/**
 * The calls {@link ObjectStoreFilesystem} needs from an object store. Keys are full object keys;
 * the filesystem adds its root prefix before calling.
 *
 * A missing object is a value (`undefined`, `false`), never a thrown error. Any other failure
 * throws, and the filesystem wraps it in {@link FilesystemError} with the path.
 *
 * @public
 */
export interface ObjectStoreClient {
  /** The object's info, or `undefined` when there is no object at `key`. */
  head(key: string): Promise<ObjectInfo | undefined>;
  /** The object's bytes, or `undefined` when there is no object at `key`. */
  get(key: string): Promise<Uint8Array | undefined>;
  /**
   * Writes the object, keeping `mtimeMs` with it (as object metadata) so `head` reports it back.
   * With `ifMatch`, the write applies only while the stored object's version is `ifMatch`, and
   * resolves `"precondition_failed"` otherwise without writing.
   */
  put(
    key: string,
    body: Uint8Array,
    options: { readonly mtimeMs: number; readonly ifMatch?: string },
  ): Promise<ObjectInfo | "precondition_failed">;
  /** Removes the object. A key with no object resolves. */
  delete(key: string): Promise<void>;
  /**
   * The objects and groups directly under `prefix`, across all pages. With `limit`, the caller only
   * needs to know whether there is any, and the client may stop after that many entries.
   */
  list(prefix: string, options?: { readonly limit?: number }): Promise<ObjectListing>;
}

/** Options for {@link ObjectStoreFilesystem}. @public */
export interface ObjectStoreFilesystemConfig {
  readonly client: ObjectStoreClient;
  /**
   * Key prefix every path lives under, such as `"tenants/acme/"`. Empty puts the files at the top of
   * the bucket. A prefix that does not end in `/` gets one.
   */
  readonly prefix?: string;
  readonly readOnly?: boolean;
}

let lastMtimeMs = 0;

/**
 * The time a write records: now, or one millisecond after the last time this process issued, so
 * two writes from one process never share a time even within a millisecond.
 */
function nextMtimeMs(): number {
  lastMtimeMs = Math.max(Date.now(), lastMtimeMs + 1);
  return lastMtimeMs;
}
const VIRTUAL_ROOT = "/";

function normalizePrefix(prefix: string | undefined): string {
  if (prefix === undefined || prefix === "") return "";
  if (firstControlCharLabel(prefix) !== undefined) {
    throw new FilesystemSecurityError(`object store prefix carries a control character`);
  }
  const trimmed = prefix.replace(/^\/+/, "");
  return trimmed.endsWith("/") ? trimmed : `${trimmed}/`;
}

/**
 * A {@link FilesystemBackend} whose files are objects under one key prefix of a bucket.
 *
 * Object stores have no directories, so a directory is the set of objects that share a prefix: it
 * exists while one object is under it, and writing `a/b/c.txt` makes `a` and `a/b` directories.
 * An empty directory cannot exist.
 *
 * Every write keeps its own millisecond `mtimeMs` in the object's metadata, because the stores keep
 * their last-modified time in seconds and two writes in one second would look the same.
 * `expectedMtime` compares against it and then writes on the store's version token, so a change
 * between the comparison and the write is reported as {@link StaleFileError} too. An object written
 * by another tool, without that metadata, reports the store's own time.
 *
 * `rename` copies and then removes the source. It is not atomic: a crash between the two steps leaves
 * both objects.
 *
 * @public
 */
export class ObjectStoreFilesystem extends FilesystemBackend {
  private readonly client: ObjectStoreClient;
  private readonly prefix: string;

  constructor(config: ObjectStoreFilesystemConfig) {
    const prefix = normalizePrefix(config.prefix);
    super({ basePath: `${VIRTUAL_ROOT}${prefix}`, readOnly: config.readOnly ?? false });
    this.client = config.client;
    this.prefix = prefix;
  }

  async readFile(path: string): Promise<string> {
    return new TextDecoder().decode(await this.readFileBytes(path));
  }

  async readFileBytes(path: string): Promise<Uint8Array> {
    const relative = this.resolve(path);
    const body = await this.call(path, () => this.client.get(this.keyOf(relative)));
    if (body === undefined) throw new FileNotFoundError(path);
    return new Uint8Array(body);
  }

  async writeFile(path: string, content: string, opts?: WriteFileOptions): Promise<FileStat> {
    const relative = this.resolve(path);
    this.assertWritable();
    if (relative === "") throw new FilesystemError(path, new Error("the root is a directory"));
    await this.assertFilePath(path, relative);
    const key = this.keyOf(relative);
    const body = new TextEncoder().encode(content);
    let ifMatch: string | undefined;
    if (opts?.expectedMtime !== undefined) {
      const current = await this.call(path, () => this.client.head(key));
      if (current !== undefined) {
        if (current.lastModifiedMs !== opts.expectedMtime) {
          throw new StaleFileError(path, opts.expectedMtime, current.lastModifiedMs);
        }
        ifMatch = current.version;
      }
    }
    const written = await this.call(path, () =>
      this.client.put(key, body, { mtimeMs: nextMtimeMs(), ifMatch }),
    );
    if (written === "precondition_failed") {
      const now = await this.call(path, () => this.client.head(key));
      throw new StaleFileError(path, opts?.expectedMtime ?? 0, now?.lastModifiedMs ?? 0);
    }
    return fileStat(written);
  }

  async stat(path: string): Promise<FileStat> {
    const relative = this.resolve(path);
    if (relative !== "") {
      const info = await this.call(path, () => this.client.head(this.keyOf(relative)));
      if (info !== undefined) return fileStat(info);
    }
    if (await this.isDirectory(path, relative)) {
      return { size: 0, mtimeMs: 0, isFile: false, isDirectory: true };
    }
    throw new FileNotFoundError(path);
  }

  async list(path: string): Promise<string[]> {
    const relative = this.resolve(path);
    const dirPrefix = this.directoryPrefix(relative);
    const listing = await this.call(path, () => this.client.list(dirPrefix));
    const names = [
      ...listing.keys.map((key) => key.slice(dirPrefix.length)),
      ...listing.prefixes.map((prefix) => prefix.slice(dirPrefix.length, -1)),
    ].filter((name) => name !== "");
    if (names.length === 0 && relative !== "") {
      const info = await this.call(path, () => this.client.head(this.keyOf(relative)));
      if (info !== undefined) {
        throw new FilesystemError(path, new Error("not a directory"));
      }
      throw new FileNotFoundError(path);
    }
    return [...new Set(names)];
  }

  async deleteFile(path: string): Promise<void> {
    const relative = this.resolve(path);
    this.assertWritable();
    const key = this.keyOf(relative);
    const info = relative === "" ? undefined : await this.call(path, () => this.client.head(key));
    if (info === undefined) throw new FileNotFoundError(path);
    await this.call(path, () => this.client.delete(key));
  }

  async rename(fromPath: string, toPath: string): Promise<void> {
    const from = this.resolve(fromPath);
    const to = this.resolve(toPath);
    this.assertWritable();
    if (to === "") throw new FilesystemError(toPath, new Error("the root is a directory"));
    const body =
      from === "" ? undefined : await this.call(fromPath, () => this.client.get(this.keyOf(from)));
    if (body === undefined) throw new FileNotFoundError(fromPath);
    if (from === to) return;
    await this.assertFilePath(toPath, to);
    await this.call(toPath, () =>
      this.client.put(this.keyOf(to), body, { mtimeMs: nextMtimeMs() }),
    );
    await this.call(fromPath, () => this.client.delete(this.keyOf(from)));
  }

  /**
   * The path relative to the root, without leading or trailing `/`; `""` is the root itself. A path
   * that leaves the root, or carries a control character, raises {@link FilesystemSecurityError}.
   */
  private resolve(path: string): string {
    if (firstControlCharLabel(path) !== undefined) {
      throw new FilesystemSecurityError(
        `path carries a control character: ${JSON.stringify(path)}`,
      );
    }
    const resolved = posix.resolve(VIRTUAL_ROOT, "root", path);
    const rootDir = `${VIRTUAL_ROOT}root`;
    if (resolved !== rootDir && !resolved.startsWith(`${rootDir}/`)) {
      throw new FilesystemSecurityError(`path leaves the filesystem root: ${path}`);
    }
    return resolved.slice(rootDir.length + 1);
  }

  private keyOf(relative: string): string {
    return `${this.prefix}${relative}`;
  }

  private directoryPrefix(relative: string): string {
    return relative === "" ? this.prefix : `${this.prefix}${relative}/`;
  }

  /**
   * Refuses a file path that is a directory, or whose parent is a file, as a local disk does with
   * EISDIR and ENOTDIR (#211). An object store keeps keys, not a tree, so it would accept both and
   * leave one name that is a file and a directory at once. The check and the write are two calls,
   * so a concurrent writer can still slip a key in between them.
   */
  private async assertFilePath(path: string, relative: string): Promise<void> {
    if (await this.isDirectory(path, relative)) {
      throw new FilesystemError(path, new Error("is a directory"));
    }
    const parts = relative.split("/");
    for (let depth = 1; depth < parts.length; depth++) {
      const parent = parts.slice(0, depth).join("/");
      const info = await this.call(path, () => this.client.head(this.keyOf(parent)));
      if (info !== undefined) {
        throw new FilesystemError(path, new Error(`not a directory: ${parent}`));
      }
    }
  }

  private async isDirectory(path: string, relative: string): Promise<boolean> {
    if (relative === "") return true;
    const listing = await this.call(path, () =>
      this.client.list(this.directoryPrefix(relative), { limit: 1 }),
    );
    return listing.keys.length > 0 || listing.prefixes.length > 0;
  }

  private async call<T>(path: string, action: () => Promise<T>): Promise<T> {
    try {
      return await action();
    } catch (error) {
      throw new FilesystemError(path, error);
    }
  }
}

function fileStat(info: ObjectInfo): FileStat {
  return { size: info.size, mtimeMs: info.lastModifiedMs, isFile: true, isDirectory: false };
}
