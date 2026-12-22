/**
 * `loopzero-fs-gcs`: a filesystem backend for `loopzero-sdk` whose files are objects in a Google
 * Cloud Storage bucket.
 *
 * @public
 */
import { type Bucket, Storage, type StorageOptions } from "@google-cloud/storage";
import {
  type ObjectInfo,
  type ObjectListing,
  type ObjectStoreClient,
  ObjectStoreFilesystem,
} from "loopzero-sdk/filesystem";

/** Options for {@link GcsFilesystem}. @public */
export interface GcsFilesystemOptions {
  /** The bucket that holds the files. It has to exist. */
  readonly bucket: string;
  /** Object name prefix the files live under, such as `"tenants/acme/"`. Default: the top. */
  readonly prefix?: string;
  readonly readOnly?: boolean;
  /** A `Storage` you configured. Give this or `storageOptions`, not both. */
  readonly storage?: Storage;
  /**
   * Options for a `Storage` the backend creates. Credentials come from the usual Google sources
   * when none are given here. For an emulator set `apiEndpoint`.
   */
  readonly storageOptions?: StorageOptions;
}

/** The metadata key a write keeps its millisecond time under. */
const MTIME_METADATA = "loopzero-mtime";

function codeOf(error: unknown): number | undefined {
  const code = (error as { code?: unknown })?.code;
  return typeof code === "number" ? code : undefined;
}

interface GcsMetadata {
  size?: string | number;
  updated?: string;
  generation?: string | number;
  metadata?: Record<string, unknown> | null;
}

function infoFrom(metadata: GcsMetadata): ObjectInfo {
  const kept = Number(metadata.metadata?.[MTIME_METADATA]);
  const updated = metadata.updated === undefined ? 0 : Date.parse(metadata.updated);
  return {
    size: Number(metadata.size ?? 0),
    lastModifiedMs: Number.isFinite(kept) && kept > 0 ? kept : updated,
    version: String(metadata.generation ?? ""),
  };
}

/** {@link ObjectStoreClient} over `@google-cloud/storage`. */
class GcsObjectClient implements ObjectStoreClient {
  constructor(private readonly bucket: Bucket) {}

  async head(key: string): Promise<ObjectInfo | undefined> {
    try {
      const [metadata] = await this.bucket.file(key).getMetadata();
      return infoFrom(metadata as GcsMetadata);
    } catch (error) {
      if (codeOf(error) === 404) return undefined;
      throw error;
    }
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    try {
      const [contents] = await this.bucket.file(key).download();
      return new Uint8Array(contents);
    } catch (error) {
      if (codeOf(error) === 404) return undefined;
      throw error;
    }
  }

  async put(
    key: string,
    body: Uint8Array,
    options: { readonly mtimeMs: number; readonly ifMatch?: string },
  ): Promise<ObjectInfo | "precondition_failed"> {
    const file = this.bucket.file(key);
    try {
      await file.save(Buffer.from(body), {
        resumable: false,
        metadata: { metadata: { [MTIME_METADATA]: String(options.mtimeMs) } },
        ...(options.ifMatch === undefined
          ? {}
          : { preconditionOpts: { ifGenerationMatch: Number(options.ifMatch) } }),
      });
    } catch (error) {
      if (codeOf(error) === 412) return "precondition_failed";
      throw error;
    }
    return {
      ...infoFrom(file.metadata as GcsMetadata),
      size: body.length,
      lastModifiedMs: options.mtimeMs,
    };
  }

  async delete(key: string): Promise<void> {
    await this.bucket.file(key).delete({ ignoreNotFound: true });
  }

  async list(prefix: string, options?: { readonly limit?: number }): Promise<ObjectListing> {
    const keys: string[] = [];
    const prefixes: string[] = [];
    let pageToken: string | undefined;
    do {
      const [files, nextQuery, response] = await this.bucket.getFiles({
        prefix,
        delimiter: "/",
        autoPaginate: false,
        maxResults: options?.limit,
        pageToken,
      });
      for (const file of files) keys.push(file.name);
      // The groups are in the JSON body: on the response itself in older clients, under `data` in 9.
      const page = response as { prefixes?: string[]; data?: { prefixes?: string[] } } | undefined;
      prefixes.push(...(page?.prefixes ?? page?.data?.prefixes ?? []));
      if (options?.limit !== undefined && keys.length + prefixes.length >= options.limit) break;
      pageToken = (nextQuery as { pageToken?: string } | null | undefined)?.pageToken;
    } while (pageToken !== undefined && pageToken !== "");
    return { keys, prefixes };
  }
}

/**
 * A filesystem backend whose files are objects in a Google Cloud Storage bucket. Give it to an
 * agent's file tools like any `FilesystemBackend`.
 *
 * ```ts
 * const fs = new GcsFilesystem({ bucket: "agent-files", prefix: "tenants/acme/" });
 * await fs.writeFile("notes/today.md", "hello");
 * ```
 *
 * Directories are name prefixes, so an empty directory does not exist. Each write keeps its time in
 * milliseconds in the object's custom metadata (`loopzero-mtime`). A write with `expectedMtime` is
 * sent with `ifGenerationMatch`, so a change between the check and the write raises
 * `StaleFileError`. `rename` copies and then deletes; it is not atomic.
 *
 * @public
 */
export class GcsFilesystem extends ObjectStoreFilesystem {
  constructor(options: GcsFilesystemOptions) {
    if (options.storage !== undefined && options.storageOptions !== undefined) {
      throw new TypeError("GcsFilesystem: give `storage` or `storageOptions`, not both");
    }
    if (options.bucket === "") throw new TypeError("GcsFilesystem: `bucket` is empty");
    const storage = options.storage ?? new Storage(options.storageOptions);
    super({
      client: new GcsObjectClient(storage.bucket(options.bucket)),
      prefix: options.prefix,
      readOnly: options.readOnly,
    });
  }
}
