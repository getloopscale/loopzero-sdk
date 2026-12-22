/**
 * `loopzero-fs-s3`: a filesystem backend for `loopzero-sdk` whose files are objects in an S3
 * bucket, on AWS or on any server that speaks the S3 API (MinIO, Ceph, R2 and others).
 *
 * @public
 */
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  type ListObjectsV2CommandOutput,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from "@aws-sdk/client-s3";
import {
  type ObjectInfo,
  type ObjectListing,
  type ObjectStoreClient,
  ObjectStoreFilesystem,
} from "loopzero-sdk/filesystem";

/** Options for {@link S3Filesystem}. @public */
export interface S3FilesystemOptions {
  /** The bucket that holds the files. It has to exist. */
  readonly bucket: string;
  /** Key prefix the files live under, such as `"tenants/acme/"`. Default: the top of the bucket. */
  readonly prefix?: string;
  readonly readOnly?: boolean;
  /**
   * A client you configured. The backend never closes a client it was given. Give this or
   * `clientConfig`, not both.
   */
  readonly client?: S3Client;
  /**
   * Configuration for a client the backend creates and closes in {@link S3Filesystem.dispose}. For
   * MinIO and other S3-compatible servers set `endpoint` and `forcePathStyle: true`.
   */
  readonly clientConfig?: S3ClientConfig;
}

/** The status code an S3 error carries, from the SDK's response metadata. */
function statusOf(error: unknown): number | undefined {
  return (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
}

/** The metadata key a write keeps its millisecond time under (`x-amz-meta-loopzero-mtime`). */
const MTIME_METADATA = "loopzero-mtime";

/**
 * A missing object. A missing bucket is not one: GET names it `NoSuchBucket` and it stays an error.
 * HEAD has no body, so there a missing bucket also reads as a missing object.
 */
function isMissingObject(error: unknown): boolean {
  const name = (error as { name?: string })?.name;
  if (name === "NoSuchBucket") return false;
  return name === "NotFound" || name === "NoSuchKey" || statusOf(error) === 404;
}

function mtimeFrom(
  metadata: Record<string, string> | undefined,
  fallback: Date | undefined,
): number {
  const kept = Number(metadata?.[MTIME_METADATA]);
  return Number.isFinite(kept) && kept > 0 ? kept : (fallback?.getTime() ?? 0);
}

/** Adds one ListObjectsV2 page's keys and common prefixes to the running lists. */
function collectPage(page: ListObjectsV2CommandOutput, keys: string[], prefixes: string[]): void {
  for (const entry of page.Contents ?? []) if (entry.Key !== undefined) keys.push(entry.Key);
  for (const entry of page.CommonPrefixes ?? []) {
    if (entry.Prefix !== undefined) prefixes.push(entry.Prefix);
  }
}

/** {@link ObjectStoreClient} over the AWS SDK's `S3Client`. */
class S3ObjectClient implements ObjectStoreClient {
  constructor(
    private readonly s3: S3Client,
    private readonly bucket: string,
  ) {}

  async head(key: string): Promise<ObjectInfo | undefined> {
    try {
      const out = await this.s3.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return {
        size: out.ContentLength ?? 0,
        lastModifiedMs: mtimeFrom(out.Metadata, out.LastModified),
        version: out.ETag ?? "",
      };
    } catch (error) {
      if (isMissingObject(error)) return undefined;
      throw error;
    }
  }

  async get(key: string): Promise<Uint8Array | undefined> {
    try {
      const out = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (out.Body === undefined) return new Uint8Array();
      return await out.Body.transformToByteArray();
    } catch (error) {
      if (isMissingObject(error)) return undefined;
      throw error;
    }
  }

  async put(
    key: string,
    body: Uint8Array,
    options: { readonly mtimeMs: number; readonly ifMatch?: string },
  ): Promise<ObjectInfo | "precondition_failed"> {
    try {
      const out = await this.s3.send(
        new PutObjectCommand({
          Bucket: this.bucket,
          Key: key,
          Body: body,
          IfMatch: options.ifMatch,
          Metadata: { [MTIME_METADATA]: String(options.mtimeMs) },
        }),
      );
      return { size: body.length, lastModifiedMs: options.mtimeMs, version: out.ETag ?? "" };
    } catch (error) {
      if (statusOf(error) === 412 || (error as { name?: string })?.name === "PreconditionFailed") {
        return "precondition_failed";
      }
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async list(prefix: string, options?: { readonly limit?: number }): Promise<ObjectListing> {
    const keys: string[] = [];
    const prefixes: string[] = [];
    let token: string | undefined;
    do {
      const out = await this.s3.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: prefix,
          Delimiter: "/",
          ContinuationToken: token,
          MaxKeys: options?.limit,
        }),
      );
      collectPage(out, keys, prefixes);
      if (options?.limit !== undefined && keys.length + prefixes.length >= options.limit) break;
      token = out.IsTruncated ? out.NextContinuationToken : undefined;
    } while (token !== undefined);
    return { keys, prefixes };
  }
}

/**
 * A filesystem backend whose files are objects in an S3 bucket. Give it to an agent's file tools
 * like any `FilesystemBackend`.
 *
 * ```ts
 * const fs = new S3Filesystem({
 *   bucket: "agent-files",
 *   prefix: "tenants/acme/",
 *   clientConfig: { region: "us-east-1" },
 * });
 * await fs.writeFile("notes/today.md", "hello");
 * ```
 *
 * Directories are key prefixes, so an empty directory does not exist. A write with
 * `expectedMtime` is conditioned on the object's ETag (S3 conditional writes), so a change between
 * the check and the write raises `StaleFileError`. Each write keeps its time in milliseconds as
 * `x-amz-meta-loopzero-mtime`, since S3 keeps last-modified in seconds. `rename` copies and then deletes; it is not
 * atomic.
 *
 * @public
 */
export class S3Filesystem extends ObjectStoreFilesystem {
  private readonly owned: S3Client | undefined;

  constructor(options: S3FilesystemOptions) {
    if (options.client !== undefined && options.clientConfig !== undefined) {
      throw new TypeError("S3Filesystem: give `client` or `clientConfig`, not both");
    }
    if (options.bucket === "") throw new TypeError("S3Filesystem: `bucket` is empty");
    const owned =
      options.client === undefined ? new S3Client(options.clientConfig ?? {}) : undefined;
    const s3 = options.client ?? (owned as S3Client);
    super({
      client: new S3ObjectClient(s3, options.bucket),
      prefix: options.prefix,
      readOnly: options.readOnly,
    });
    this.owned = owned;
  }

  /** Closes the client the backend created. A client passed in `client` stays open. */
  async dispose(): Promise<void> {
    this.owned?.destroy();
  }
}
