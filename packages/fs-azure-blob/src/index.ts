/**
 * `loopzero-fs-azure-blob`: a filesystem backend for `loopzero-sdk` whose files are blobs in an
 * Azure Blob Storage container.
 *
 * @public
 */
import { BlobServiceClient, type ContainerClient } from "@azure/storage-blob";
import {
  type ObjectInfo,
  type ObjectListing,
  type ObjectStoreClient,
  ObjectStoreFilesystem,
} from "loopzero-sdk/filesystem";

/** Options for {@link AzureBlobFilesystem}. @public */
export interface AzureBlobFilesystemOptions {
  /** The container that holds the files. It has to exist. */
  readonly container: string;
  /** Blob name prefix the files live under, such as `"tenants/acme/"`. Default: the top. */
  readonly prefix?: string;
  readonly readOnly?: boolean;
  /** A `BlobServiceClient` you configured. Give this or `connectionString`, not both. */
  readonly serviceClient?: BlobServiceClient;
  /** A storage account connection string for a client the backend creates. */
  readonly connectionString?: string;
}

/** The metadata key a write keeps its millisecond time under. Azure names are C# identifiers. */
const MTIME_METADATA = "loopzeromtime";

interface AzureError {
  statusCode?: number;
  code?: string;
  details?: { errorCode?: string };
}

/** The service error code; on HEAD it comes from the `x-ms-error-code` header. */
function errorCodeOf(error: unknown): string | undefined {
  const e = error as AzureError;
  return e?.code ?? e?.details?.errorCode;
}

/** A missing blob. A missing container is not one and stays an error. */
function isMissingBlob(error: unknown): boolean {
  const e = error as AzureError;
  if (e?.statusCode !== 404) return false;
  const code = errorCodeOf(error);
  return code === undefined || code === "BlobNotFound";
}

function mtimeFrom(
  metadata: Record<string, string> | undefined,
  fallback: Date | undefined,
): number {
  const kept = Number(metadata?.[MTIME_METADATA]);
  return Number.isFinite(kept) && kept > 0 ? kept : (fallback?.getTime() ?? 0);
}

/** {@link ObjectStoreClient} over `@azure/storage-blob`. */
class AzureObjectClient implements ObjectStoreClient {
  constructor(private readonly container: ContainerClient) {}

  async head(key: string): Promise<ObjectInfo | undefined> {
    try {
      const props = await this.container.getBlockBlobClient(key).getProperties();
      return {
        size: props.contentLength ?? 0,
        lastModifiedMs: mtimeFrom(props.metadata, props.lastModified),
        version: props.etag ?? "",
      };
    } catch (error) {
      if (isMissingBlob(error)) return undefined;
      throw error;
    }
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    try {
      return new Uint8Array(await this.container.getBlockBlobClient(key).downloadToBuffer());
    } catch (error) {
      if (isMissingBlob(error)) return undefined;
      throw error;
    }
  }

  async put(
    key: string,
    body: Uint8Array,
    options: { readonly mtimeMs: number; readonly ifMatch?: string },
  ): Promise<ObjectInfo | "precondition_failed"> {
    try {
      const out = await this.container.getBlockBlobClient(key).upload(body, body.length, {
        metadata: { [MTIME_METADATA]: String(options.mtimeMs) },
        conditions: options.ifMatch === undefined ? undefined : { ifMatch: options.ifMatch },
      });
      return { size: body.length, lastModifiedMs: options.mtimeMs, version: out.etag ?? "" };
    } catch (error) {
      if ((error as AzureError)?.statusCode === 412) return "precondition_failed";
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await this.container.getBlockBlobClient(key).deleteIfExists();
  }

  async list(prefix: string, options?: { readonly limit?: number }): Promise<ObjectListing> {
    const keys: string[] = [];
    const prefixes: string[] = [];
    const pages = this.container
      .listBlobsByHierarchy("/", { prefix })
      .byPage(options?.limit === undefined ? undefined : { maxPageSize: options.limit });
    for await (const page of pages) {
      for (const blob of page.segment.blobItems) keys.push(blob.name);
      for (const group of page.segment.blobPrefixes ?? []) prefixes.push(group.name);
      if (options?.limit !== undefined && keys.length + prefixes.length >= options.limit) break;
    }
    return { keys, prefixes };
  }
}

/**
 * A filesystem backend whose files are blobs in an Azure Blob Storage container. Give it to an
 * agent's file tools like any `FilesystemBackend`.
 *
 * ```ts
 * const fs = new AzureBlobFilesystem({
 *   container: "agent-files",
 *   prefix: "tenants/acme/",
 *   connectionString: process.env.AZURE_STORAGE_CONNECTION_STRING,
 * });
 * await fs.writeFile("notes/today.md", "hello");
 * ```
 *
 * Directories are name prefixes, so an empty directory does not exist. Each write keeps its time in
 * milliseconds in the blob's metadata (`loopzeromtime`). A write with `expectedMtime` is sent with
 * `If-Match` on the ETag, so a change between the check and the write raises `StaleFileError`.
 * `rename` copies and then deletes; it is not atomic.
 *
 * @public
 */
export class AzureBlobFilesystem extends ObjectStoreFilesystem {
  constructor(options: AzureBlobFilesystemOptions) {
    if ((options.serviceClient === undefined) === (options.connectionString === undefined)) {
      throw new TypeError(
        "AzureBlobFilesystem: give exactly one of `serviceClient` and `connectionString`",
      );
    }
    if (options.container === "") throw new TypeError("AzureBlobFilesystem: `container` is empty");
    const service =
      options.serviceClient ??
      BlobServiceClient.fromConnectionString(options.connectionString as string);
    super({
      client: new AzureObjectClient(service.getContainerClient(options.container)),
      prefix: options.prefix,
      readOnly: options.readOnly,
    });
  }
}
