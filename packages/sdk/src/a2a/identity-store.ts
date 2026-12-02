/**
 * A persisted A2A identity: created on first use, then read back from the same file (#1558).
 *
 * The file holds `{ publicKey, privateKey }`. Two older shapes an app may have written are read and
 * migrated on load: `{ identity: { publicKey, privateKey } }`, and the same with the per-peer `sent`
 * and `received` sequence counters beside it.
 */

import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { ConfigurationError } from "../errors.js";
import { replaceFileAtomic } from "../internal/persistence/atomic-write.js";
import { withFileLock } from "../internal/persistence/file-lock.js";
import { type A2AIdentity, derivePublicKey, generateA2AIdentity } from "./sealed-transport.js";

/**
 * Thrown by {@link jsonIdentityStore} when the identity file exists but its content cannot be used:
 * not JSON, no key pair, keys that are not raw 32-byte X25519 keys, a public key that does not
 * belong to the private key, or legacy counters with no sequences file to move them to. The file is
 * left unchanged and no new identity is generated, since a new key would break trust with every
 * peer that knows the old one. `file` names it.
 *
 * @experimental
 * @public
 */
export class A2AIdentityFileError extends ConfigurationError {
  override readonly name: string = "A2AIdentityFileError";
  readonly file: string;

  constructor(file: string, reason: string, options: { cause?: unknown } = {}) {
    super(`a2a identity file ${file} ${reason}; it was left unchanged.`, {
      ...options,
      code: "a2a_identity_file_invalid",
    });
    this.file = file;
  }
}

/** Options for {@link jsonIdentityStore}. @experimental @public */
export interface JsonIdentityStoreOptions {
  /**
   * The sequence counter file the app gives `jsonSequenceStore`. When the identity file still carries
   * `sent` / `received` counters from an older format, they are merged into this file (keeping the
   * higher counter per peer) before the identity file is rewritten without them. Without it, such a
   * file is refused with {@link A2AIdentityFileError}, because dropping the counters would let a
   * peer reuse or replay a sequence number.
   */
  readonly sequencesFile?: string;
}

type Counters = Record<"sent" | "received", Record<string, number>>;

interface StoredIdentity {
  readonly identity: A2AIdentity;
  /** Whether the file is in an older shape and must be rewritten. */
  readonly legacy: boolean;
  readonly counters?: Counters;
}

// First loads of one file share one promise, across store instances in this process.
const pending = new Map<string, Promise<A2AIdentity>>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readKeyPair(value: unknown, file: string): A2AIdentity {
  if (
    !isRecord(value) ||
    typeof value.publicKey !== "string" ||
    typeof value.privateKey !== "string"
  ) {
    throw new A2AIdentityFileError(file, "is malformed: no publicKey and privateKey strings");
  }
  let derived: string;
  try {
    derived = derivePublicKey(value.privateKey);
  } catch (cause) {
    throw new A2AIdentityFileError(file, "is malformed: privateKey is not a raw X25519 key", {
      cause,
    });
  }
  if (derived !== value.publicKey) {
    throw new A2AIdentityFileError(file, "is malformed: publicKey does not belong to privateKey");
  }
  return { publicKey: value.publicKey, privateKey: value.privateKey };
}

function readCounterMap(source: unknown, label: string, file: string): Record<string, number> {
  if (!isRecord(source))
    throw new A2AIdentityFileError(file, `is malformed: ${label} is not a map`);
  const out: Record<string, number> = {};
  for (const [peer, seq] of Object.entries(source)) {
    if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) {
      throw new A2AIdentityFileError(file, `is malformed: ${label}.${peer} is not a counter`);
    }
    out[peer] = seq;
  }
  return out;
}

function readCounters(parsed: Record<string, unknown>, file: string): Counters | undefined {
  if (parsed.sent === undefined && parsed.received === undefined) return undefined;
  return {
    sent: readCounterMap(parsed.sent ?? {}, "sent", file),
    received: readCounterMap(parsed.received ?? {}, "received", file),
  };
}

function parseStored(text: string, file: string): StoredIdentity {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    throw new A2AIdentityFileError(file, "is malformed: not JSON", { cause });
  }
  if (!isRecord(parsed)) throw new A2AIdentityFileError(file, "is malformed: not a JSON object");
  if (!("identity" in parsed)) return { identity: readKeyPair(parsed, file), legacy: false };
  const counters = readCounters(parsed, file);
  return {
    identity: readKeyPair(parsed.identity, file),
    legacy: true,
    ...(counters !== undefined ? { counters } : {}),
  };
}

async function readCounterFile(file: string): Promise<Counters> {
  if (!existsSync(file)) return { sent: {}, received: {} };
  // Read with the same reader `jsonSequenceStore` uses, so what it would load is what is merged.
  const parsed = JSON.parse(await readFile(file, "utf8")) as Partial<Counters> | null;
  const counters: Counters = { sent: {}, received: {} };
  for (const kind of ["sent", "received"] as const) {
    for (const [peer, seq] of Object.entries(parsed?.[kind] ?? {})) {
      if (Number.isSafeInteger(seq)) counters[kind][peer] = seq;
    }
  }
  return counters;
}

async function mergeCounters(sequencesFile: string, legacy: Counters): Promise<void> {
  const merged = await readCounterFile(sequencesFile);
  for (const kind of ["sent", "received"] as const) {
    for (const [peer, seq] of Object.entries(legacy[kind])) {
      merged[kind][peer] = Math.max(merged[kind][peer] ?? 0, seq);
    }
  }
  await replaceFileAtomic(sequencesFile, JSON.stringify(merged), { mode: 0o600 });
}

async function migrate(
  file: string,
  stored: StoredIdentity,
  options: JsonIdentityStoreOptions,
): Promise<void> {
  if (stored.counters !== undefined) {
    if (options.sequencesFile === undefined) {
      throw new A2AIdentityFileError(
        file,
        "holds sequence counters from an older format and no sequencesFile was given to move them to",
      );
    }
    // Counters first: a crash before the rewrite leaves them in both files, and the next load's
    // merge keeps the higher value, so the migration can run again safely.
    await mergeCounters(options.sequencesFile, stored.counters);
  }
  await replaceFileAtomic(file, JSON.stringify(stored.identity), { mode: 0o600 });
}

async function loadOrCreate(file: string, options: JsonIdentityStoreOptions): Promise<A2AIdentity> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  return withFileLock(resolve(file), async () => {
    if (existsSync(file)) {
      const stored = parseStored(await readFile(file, "utf8"), file);
      if (stored.legacy) await migrate(file, stored, options);
      return stored.identity;
    }
    const identity = generateA2AIdentity();
    await replaceFileAtomic(file, JSON.stringify(identity), { mode: 0o600 });
    return identity;
  });
}

/**
 * Identity persisted to a JSON file: created on first `load()` (file mode 0600, a new parent
 * directory 0700), read back afterwards. A file in an older shape (`{ identity }`, optionally with
 * `sent` / `received` counters) is migrated on load to `{ publicKey, privateKey }`, its counters
 * going to `options.sequencesFile`. Content that cannot be used rejects with
 * {@link A2AIdentityFileError} and is never replaced by a new identity. Concurrent first loads in
 * one process resolve to the same identity; separate processes are coordinated through a lock file
 * when the optional `proper-lockfile` peer is installed.
 *
 * @experimental
 * @public
 */
export function jsonIdentityStore(
  file: string,
  options: JsonIdentityStoreOptions = {},
): { load(): Promise<A2AIdentity> } {
  const key = resolve(file);
  return {
    load() {
      const inflight = pending.get(key);
      if (inflight) return inflight;
      const run = loadOrCreate(file, options).finally(() => pending.delete(key));
      pending.set(key, run);
      return run;
    },
  };
}
