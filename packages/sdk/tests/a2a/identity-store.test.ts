import {
  closeSync,
  fstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  type A2AIdentity,
  A2AIdentityFileError,
  generateA2AIdentity,
  jsonIdentityStore,
  jsonSequenceStore,
} from "../../src/a2a/index.js";
import { removeTempDirRobustSync } from "../helpers/temp-workspace.js";

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "a2a-id-"));
  onTestFinished(() => removeTempDirRobustSync(dir));
  return dir;
}

describe("jsonIdentityStore", () => {
  it("two concurrent first loads share one identity, file is 0600", async () => {
    const file = join(tmp(), "sub", "identity.json");
    const store = jsonIdentityStore(file);
    const [a, b] = await Promise.all([store.load(), store.load()]);
    expect(a.publicKey).toBe(b.publicKey);
    const fd = openSync(file, "r");
    try {
      expect(fstatSync(fd).mode & 0o777).toBe(0o600);
      expect(JSON.parse(readFileSync(fd, "utf8")).publicKey).toBe(a.publicKey);
    } finally {
      closeSync(fd);
    }
    expect(statSync(join(file, "..")).mode & 0o777).toBe(0o700);
    expect((await jsonIdentityStore(file).load()).publicKey).toBe(a.publicKey);
  });

  it("rejects a malformed file without replacing it", async () => {
    const file = join(tmp(), "identity.json");
    writeFileSync(file, "{}");
    await expect(jsonIdentityStore(file).load()).rejects.toThrow(/malformed/);
    expect(readFileSync(file, "utf8")).toBe("{}");
  });
});

/**
 * Files an app wrote before it used this store: the identity wrapped as `{ identity }`, and an
 * older version of the same app that also kept the send and receive counters beside it. The shapes
 * are the ones that app's writer produced: `JSON.stringify({ identity })` on every load, and
 * `{ identity, sent, received }` before the counters moved to their own file.
 */
interface WrappedIdentityFile {
  identity: A2AIdentity;
  sent?: Record<string, number>;
  received?: Record<string, number>;
}

function writeWrapped(file: string, content: WrappedIdentityFile): void {
  writeFileSync(file, JSON.stringify(content), { mode: 0o600 });
}

describe("jsonIdentityStore reading a wrapped identity file", () => {
  it("loads the wrapped identity unchanged", async () => {
    const file = join(tmp(), "relay.json");
    const identity = generateA2AIdentity();
    writeWrapped(file, { identity });
    expect(await jsonIdentityStore(file).load()).toEqual(identity);
  });

  it("rewrites the wrapped file in the flat shape with mode 0600", async () => {
    const file = join(tmp(), "relay.json");
    const identity = generateA2AIdentity();
    writeWrapped(file, { identity });
    await jsonIdentityStore(file).load();
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(identity);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("moves legacy counters into the sequences file it is given", async () => {
    const dir = tmp();
    const file = join(dir, "relay.json");
    const sequencesFile = join(dir, "relay-sequences.json");
    writeWrapped(file, {
      identity: generateA2AIdentity(),
      sent: { peer: 7 },
      received: { peer: 4 },
    });
    await jsonIdentityStore(file, { sequencesFile }).load();
    const sequences = jsonSequenceStore(sequencesFile);
    expect(await sequences.nextSent("peer")).toBe(8);
    expect(await sequences.acceptReceived("peer", 4)).toBe(false);
    expect(await sequences.acceptReceived("peer", 5)).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8"))).not.toHaveProperty("sent");
  });

  it("keeps the higher counter when the sequences file already exists", async () => {
    const dir = tmp();
    const file = join(dir, "relay.json");
    const sequencesFile = join(dir, "relay-sequences.json");
    writeFileSync(sequencesFile, JSON.stringify({ sent: { a: 2, b: 9 }, received: { a: 5 } }));
    writeWrapped(file, {
      identity: generateA2AIdentity(),
      sent: { a: 3, b: 1 },
      received: { a: 1, c: 6 },
    });
    await jsonIdentityStore(file, { sequencesFile }).load();
    expect(JSON.parse(readFileSync(sequencesFile, "utf8"))).toEqual({
      sent: { a: 3, b: 9 },
      received: { a: 5, c: 6 },
    });
  });

  it("refuses legacy counters when no sequences file is given, leaving the file as it was", async () => {
    const file = join(tmp(), "relay.json");
    writeWrapped(file, { identity: generateA2AIdentity(), sent: { peer: 7 } });
    const before = readFileSync(file, "utf8");
    const err = await jsonIdentityStore(file)
      .load()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(A2AIdentityFileError);
    expect(err).toMatchObject({ file, code: "a2a_identity_file_invalid" });
    expect(readFileSync(file, "utf8")).toBe(before);
  });
});

describe("jsonIdentityStore with unusable content", () => {
  const cases: Array<[string, string]> = [
    ["not JSON", "{"],
    ["an array", "[]"],
    ["a wrapper without keys", JSON.stringify({ identity: {} })],
    ["a key that is not 32 bytes", JSON.stringify({ publicKey: "abc", privateKey: "abc" })],
    [
      "a public key that does not belong to the private key",
      JSON.stringify({
        publicKey: generateA2AIdentity().publicKey,
        privateKey: generateA2AIdentity().privateKey,
      }),
    ],
  ];

  it.each(cases)("throws A2AIdentityFileError naming the file for %s", async (_label, text) => {
    const file = join(tmp(), "identity.json");
    writeFileSync(file, text);
    const err = await jsonIdentityStore(file)
      .load()
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(A2AIdentityFileError);
    expect(err).toMatchObject({ file });
    expect((err as Error).message).toContain(file);
    expect(readFileSync(file, "utf8")).toBe(text);
  });
});
