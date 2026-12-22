# loopzero-fs-s3

An S3 filesystem backend for [`loopzero-sdk`](../sdk). An agent's file tools read and write objects
under a key prefix of a bucket instead of files on the local disk, so the files outlive the host
and every host that serves the agent sees the same ones. It works with AWS S3 and with servers that
speak the S3 API, such as RustFS, Ceph or Cloudflare R2.

## Install

```bash
pnpm add loopzero-fs-s3
```

## Use

```ts
import { Agent } from "loopzero-sdk";
import { S3Filesystem } from "loopzero-fs-s3";

const files = new S3Filesystem({
  bucket: "agent-files",
  prefix: "tenants/acme/",
  clientConfig: { region: "us-east-1" },
});

await files.writeFile("notes/today.md", "hello");
await files.readFile("notes/today.md"); // "hello"
```

Pass it wherever `loopzero-sdk` takes a `FilesystemBackend`. For an S3-compatible server, set the
endpoint and path-style addressing:

```ts
new S3Filesystem({
  bucket: "agent-files",
  clientConfig: {
    endpoint: "http://localhost:9000",
    region: "us-east-1",
    forcePathStyle: true,
    credentials: { accessKeyId: "...", secretAccessKey: "..." },
  },
});
```

Give `client` instead of `clientConfig` to share an `S3Client` you already have. The backend closes
only a client it created, in `dispose()`.

## How it maps to S3

- A path is the object key `<prefix><path>`. A path that leaves the prefix (`../x`) raises
  `FilesystemSecurityError`.
- Directories are key prefixes. Writing `a/b/c.txt` makes `a` and `a/b` directories, and an empty
  directory cannot exist.
- Each write keeps its time in milliseconds as the object metadata `x-amz-meta-loopzero-mtime`,
  because S3 keeps last-modified in seconds. A write with `expectedMtime` compares against it and is
  then sent with `If-Match` on the ETag, so a change by another writer raises `StaleFileError`. The
  server has to support conditional writes (`If-Match` on `PutObject`), as AWS S3 does.
- `rename` copies and then deletes the source. It is not atomic.
- `readOnly: true` refuses every write with `FilesystemReadOnlyError`.

The bucket has to exist; the backend never creates or deletes buckets.

## Testing

The contract suite from `loopzero-sdk/testing` runs against a real server when
`LOOPZERO_S3_CONTRACT_ENDPOINT` is set:

```bash
docker run -d -p 9000:9000 -e RUSTFS_ACCESS_KEY=minioadmin -e RUSTFS_SECRET_KEY=minioadmin rustfs/rustfs:1.1.0
LOOPZERO_S3_CONTRACT_ENDPOINT=http://127.0.0.1:9000 pnpm test
```
