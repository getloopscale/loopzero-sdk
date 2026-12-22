/**
 * `AzureBlobFilesystem` against a Blob Storage server. The cases run when
 * `LOOPZERO_AZURE_CONTRACT_CONNECTION_STRING` names one (CI starts Azurite in a container, reached
 * with `UseDevelopmentStorage=true`) and skip otherwise. `LOOPZERO_CONTRACT_REQUIRED=1` turns the
 * skip into a failure.
 */
import { randomBytes } from "node:crypto";

import { BlobServiceClient } from "@azure/storage-blob";
import { filesystemBackendConformanceCases } from "loopzero-sdk/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { AzureBlobFilesystem } from "../src/index.js";

const CONNECTION = (process.env.LOOPZERO_AZURE_CONTRACT_CONNECTION_STRING ?? "").trim();
if (CONNECTION === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error(
    "LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_AZURE_CONTRACT_CONNECTION_STRING is not set",
  );
}

const container = `loopzero-contract-${randomBytes(4).toString("hex")}`;
let service: BlobServiceClient;
let roots = 0;

describe.skipIf(CONNECTION === "")("AzureBlobFilesystem against a Blob Storage server", () => {
  beforeAll(async () => {
    service = BlobServiceClient.fromConnectionString(CONNECTION);
    await service.createContainer(container);
  });

  afterAll(async () => {
    await service.getContainerClient(container).delete();
  });

  describe("the filesystem conformance suite", () => {
    const factory = {
      freshRoot: async () => {
        roots += 1;
        return `case-${roots}/`;
      },
      open: async (root: string, { readOnly }: { readonly readOnly: boolean }) =>
        new AzureBlobFilesystem({ container, prefix: root, readOnly, serviceClient: service }),
    };
    for (const c of filesystemBackendConformanceCases(factory)) it(c.name, c.run);
  });

  it("tells two writes in the same second apart, so the older one is stale", async () => {
    // Blob Storage keeps last-modified in seconds; both writes below usually land in one second.
    const fs = new AzureBlobFilesystem({ container, prefix: "quick/", serviceClient: service });
    const other = new AzureBlobFilesystem({ container, prefix: "quick/", serviceClient: service });
    const first = await fs.writeFile("doc.txt", "v1");
    const second = await other.writeFile("doc.txt", "v2");

    const write = fs.writeFile("doc.txt", "mine", { expectedMtime: first.mtimeMs });

    await expect(write).rejects.toMatchObject({ name: "StaleFileError" });
    expect((await other.stat("doc.txt")).mtimeMs).toBe(second.mtimeMs);
    expect(await fs.readFile("doc.txt")).toBe("v2");
  });

  it("reports a missing container as FilesystemError naming the path", async () => {
    const fs = new AzureBlobFilesystem({
      container: `${container}-absent`,
      serviceClient: service,
    });

    await expect(fs.readFile("a.txt")).rejects.toMatchObject({
      name: "FilesystemError",
      path: "a.txt",
    });
  });
});

describe("AzureBlobFilesystem options", () => {
  it("refuses a service client and a connection string together", () => {
    expect(
      () =>
        new AzureBlobFilesystem({
          container: "c",
          serviceClient: BlobServiceClient.fromConnectionString("UseDevelopmentStorage=true"),
          connectionString: "UseDevelopmentStorage=true",
        }),
    ).toThrow(/exactly one/);
  });
});
