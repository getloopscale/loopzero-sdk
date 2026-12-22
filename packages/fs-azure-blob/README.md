# loopzero-fs-azure-blob

An Azure Blob Storage filesystem backend for [`loopzero-sdk`](../sdk). An agent's file tools read
and write blobs under a name prefix of a container instead of files on the local disk, so the files
outlive the host and every host that serves the agent sees the same ones.

## Install

```bash
pnpm add loopzero-fs-azure-blob
```

## Use

```ts
import { AzureBlobFilesystem } from "loopzero-fs-azure-blob";

const files = new AzureBlobFilesystem({
  container: "agent-files",
  prefix: "tenants/acme/",
  connectionString: process.env.AZURE_STORAGE_CONNECTION_STRING,
});

await files.writeFile("notes/today.md", "hello");
await files.readFile("notes/today.md"); // "hello"
```

Pass it wherever `loopzero-sdk` takes a `FilesystemBackend`. Give `serviceClient` instead of
`connectionString` to share a `BlobServiceClient` you already have, for example one signed in with
`@azure/identity`.

## How it maps to Blob Storage

- A path is the blob name `<prefix><path>`. A path that leaves the prefix (`../x`) raises
  `FilesystemSecurityError`.
- Directories are name prefixes. Writing `a/b/c.txt` makes `a` and `a/b` directories, and an empty
  directory cannot exist.
- Each write keeps its time in milliseconds in the blob's metadata (`loopzeromtime`), because Blob
  Storage keeps last-modified in seconds. A write with `expectedMtime` compares against it and is
  then sent with `If-Match` on the ETag, so a change by another writer raises `StaleFileError`.
- `rename` copies and then deletes the source. It is not atomic.
- `readOnly: true` refuses every write with `FilesystemReadOnlyError`.

The container has to exist; the backend never creates or deletes containers.

## Testing

The contract suite from `loopzero-sdk/testing` runs against
[Azurite](https://github.com/Azure/Azurite) when `LOOPZERO_AZURE_CONTRACT_CONNECTION_STRING` is set:

```bash
docker run -d -p 10000:10000 mcr.microsoft.com/azure-storage/azurite azurite-blob --blobHost 0.0.0.0 --skipApiVersionCheck --loose
LOOPZERO_AZURE_CONTRACT_CONNECTION_STRING="UseDevelopmentStorage=true" pnpm test
```
