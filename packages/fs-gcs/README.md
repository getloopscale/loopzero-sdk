# loopzero-fs-gcs

A Google Cloud Storage filesystem backend for [`loopzero-sdk`](../sdk). An agent's file tools read
and write objects under a name prefix of a bucket instead of files on the local disk, so the files
outlive the host and every host that serves the agent sees the same ones.

## Install

```bash
pnpm add loopzero-fs-gcs
```

## Use

```ts
import { GcsFilesystem } from "loopzero-fs-gcs";

const files = new GcsFilesystem({ bucket: "agent-files", prefix: "tenants/acme/" });

await files.writeFile("notes/today.md", "hello");
await files.readFile("notes/today.md"); // "hello"
```

Pass it wherever `loopzero-sdk` takes a `FilesystemBackend`. Credentials come from the usual Google
sources (Application Default Credentials). Give `storageOptions` to configure the client the backend
creates, or `storage` to share a `Storage` you already have.

## How it maps to Cloud Storage

- A path is the object name `<prefix><path>`. A path that leaves the prefix (`../x`) raises
  `FilesystemSecurityError`.
- Directories are name prefixes. Writing `a/b/c.txt` makes `a` and `a/b` directories, and an empty
  directory cannot exist.
- Each write keeps its time in milliseconds in the object's custom metadata (`loopzero-mtime`). A
  write with `expectedMtime` compares against it and is then sent with `ifGenerationMatch`, so a
  change by another writer raises `StaleFileError`.
- `rename` copies and then deletes the source. It is not atomic.
- `readOnly: true` refuses every write with `FilesystemReadOnlyError`.

The bucket has to exist; the backend never creates or deletes buckets.

## Testing

The contract suite from `loopzero-sdk/testing` runs against
[fake-gcs-server](https://github.com/fsouza/fake-gcs-server) when `LOOPZERO_GCS_CONTRACT_ENDPOINT`
is set:

```bash
docker run -d -p 4443:4443 fsouza/fake-gcs-server -scheme http -backend memory
LOOPZERO_GCS_CONTRACT_ENDPOINT=http://127.0.0.1:4443 pnpm test
```
