/**
 * `GcsFilesystem` against a GCS server. The cases run when `LOOPZERO_GCS_CONTRACT_ENDPOINT` names
 * one (CI starts fake-gcs-server in a container) and skip otherwise. `LOOPZERO_CONTRACT_REQUIRED=1`
 * turns the skip into a failure.
 */
import { randomBytes } from "node:crypto";

import { Storage } from "@google-cloud/storage";
import { PassThroughClient } from "google-auth-library";
import { filesystemBackendConformanceCases } from "loopzero-sdk/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GcsFilesystem } from "../src/index.js";

const ENDPOINT = (process.env.LOOPZERO_GCS_CONTRACT_ENDPOINT ?? "").trim();
if (ENDPOINT === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error("LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_GCS_CONTRACT_ENDPOINT is not set");
}

// The emulator takes no credentials; a pass-through client sends none.
const storageOptions = {
  apiEndpoint: ENDPOINT,
  projectId: "loopzero-contract",
  authClient: new PassThroughClient(),
};
const bucket = `loopzero-contract-${randomBytes(4).toString("hex")}`;
let storage: Storage;
let roots = 0;

describe.skipIf(ENDPOINT === "")("GcsFilesystem against a GCS server", () => {
  beforeAll(async () => {
    storage = new Storage(storageOptions);
    await storage.createBucket(bucket);
  });

  afterAll(async () => {
    await storage.bucket(bucket).deleteFiles({ force: true });
    await storage.bucket(bucket).delete();
  });

  describe("the filesystem conformance suite", () => {
    const factory = {
      freshRoot: async () => {
        roots += 1;
        return `case-${roots}/`;
      },
      open: async (root: string, { readOnly }: { readonly readOnly: boolean }) =>
        new GcsFilesystem({ bucket, prefix: root, readOnly, storage }),
    };
    for (const c of filesystemBackendConformanceCases(factory)) it(c.name, c.run);
  });

  it("tells two quick writes apart, so the older one is stale", async () => {
    const fs = new GcsFilesystem({ bucket, prefix: "quick/", storage });
    const other = new GcsFilesystem({ bucket, prefix: "quick/", storage });
    const first = await fs.writeFile("doc.txt", "v1");
    const second = await other.writeFile("doc.txt", "v2");

    const write = fs.writeFile("doc.txt", "mine", { expectedMtime: first.mtimeMs });

    await expect(write).rejects.toMatchObject({ name: "StaleFileError" });
    expect((await other.stat("doc.txt")).mtimeMs).toBe(second.mtimeMs);
    expect(await fs.readFile("doc.txt")).toBe("v2");
  });

  it("reports a missing bucket as FilesystemError naming the path", async () => {
    const fs = new GcsFilesystem({ bucket: `${bucket}-absent`, storage });

    await expect(fs.writeFile("a.txt", "x")).rejects.toMatchObject({
      name: "FilesystemError",
      path: "a.txt",
    });
  });
});

describe("GcsFilesystem options", () => {
  it("refuses a storage and storage options together", () => {
    expect(
      () => new GcsFilesystem({ bucket: "b", storage: new Storage(), storageOptions: {} }),
    ).toThrow(/not both/);
  });
});
