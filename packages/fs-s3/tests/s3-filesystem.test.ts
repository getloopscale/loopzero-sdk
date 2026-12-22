/**
 * `S3Filesystem` against a real S3 server. The cases run when `LOOPZERO_S3_CONTRACT_ENDPOINT` names
 * one (CI starts RustFS in a container) and skip otherwise. `LOOPZERO_CONTRACT_REQUIRED=1` turns
 * the skip into a failure, so a CI job that lost its server cannot pass by skipping.
 *
 * Every run works in a bucket of its own and empties it afterwards.
 */
import { randomBytes } from "node:crypto";

import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { filesystemBackendConformanceCases } from "loopzero-sdk/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { S3Filesystem } from "../src/index.js";

const ENDPOINT = (process.env.LOOPZERO_S3_CONTRACT_ENDPOINT ?? "").trim();
if (ENDPOINT === "" && process.env.LOOPZERO_CONTRACT_REQUIRED === "1") {
  throw new Error("LOOPZERO_CONTRACT_REQUIRED=1 but LOOPZERO_S3_CONTRACT_ENDPOINT is not set");
}

const clientConfig = {
  endpoint: ENDPOINT,
  region: "us-east-1",
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.LOOPZERO_S3_CONTRACT_ACCESS_KEY ?? "minioadmin",
    secretAccessKey: process.env.LOOPZERO_S3_CONTRACT_SECRET_KEY ?? "minioadmin",
  },
};
const bucket = `loopzero-contract-${randomBytes(4).toString("hex")}`;
let admin: S3Client;
let roots = 0;

async function emptyBucket(): Promise<void> {
  let token: string | undefined;
  do {
    const page = await admin.send(
      new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }),
    );
    const keys = (page.Contents ?? []).flatMap((o) =>
      o.Key === undefined ? [] : [{ Key: o.Key }],
    );
    if (keys.length > 0) {
      await admin.send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys } }));
    }
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token !== undefined);
}

describe.skipIf(ENDPOINT === "")("S3Filesystem against an S3 server", () => {
  beforeAll(async () => {
    admin = new S3Client(clientConfig);
    await admin.send(new CreateBucketCommand({ Bucket: bucket }));
  });

  afterAll(async () => {
    await emptyBucket();
    await admin.send(new DeleteBucketCommand({ Bucket: bucket }));
    admin.destroy();
  });

  describe("the filesystem conformance suite", () => {
    const factory = {
      freshRoot: async () => {
        roots += 1;
        return `case-${roots}/`;
      },
      open: async (root: string, { readOnly }: { readonly readOnly: boolean }) =>
        new S3Filesystem({ bucket, prefix: root, readOnly, clientConfig }),
      dispose: async (backend: unknown) => (backend as S3Filesystem).dispose(),
    };
    for (const c of filesystemBackendConformanceCases(factory)) it(c.name, c.run);
  });

  it("tells two writes in the same second apart, so the older one is stale", async () => {
    // S3 keeps last-modified in seconds; both writes below usually land in one second.
    const fs = new S3Filesystem({ bucket, prefix: "same-second/", clientConfig });
    const other = new S3Filesystem({ bucket, prefix: "same-second/", clientConfig });
    const first = await fs.writeFile("doc.txt", "v1");
    const second = await other.writeFile("doc.txt", "v2");

    const write = fs.writeFile("doc.txt", "mine", { expectedMtime: first.mtimeMs });

    await expect(write).rejects.toMatchObject({ name: "StaleFileError" });
    expect((await other.stat("doc.txt")).mtimeMs).toBe(second.mtimeMs);
    expect(await fs.readFile("doc.txt")).toBe("v2");
    await fs.dispose();
    await other.dispose();
  });

  it("reports a missing bucket as FilesystemError naming the path", async () => {
    const fs = new S3Filesystem({ bucket: `${bucket}-absent`, clientConfig });

    await expect(fs.readFile("a.txt")).rejects.toMatchObject({
      name: "FilesystemError",
      path: "a.txt",
    });
    await fs.dispose();
  });
});

describe("S3Filesystem options", () => {
  it("refuses a client and a client configuration together", () => {
    expect(
      () => new S3Filesystem({ bucket: "b", client: new S3Client({}), clientConfig: {} }),
    ).toThrow(/not both/);
  });
});
