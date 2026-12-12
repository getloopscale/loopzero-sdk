/**
 * Shared plumbing for the tools that take an injected `filesystem` provider but need more than
 * the four abstract `FilesystemBackend` methods (`apply_patch` needs delete and rename; the
 * binary readers need `readFileBytes`).
 *
 * Nothing here touches the local disk: with a backend configured, the backend is the only storage
 * these tools may reach, so confinement is checked lexically against `projectRoot` and the backend
 * then applies its own boundary (symlinks included) to the path it receives.
 *
 * Internal module, not part of the public API.
 */

import { isAbsolute, relative, resolve, sep } from "node:path";
import {
  FileNotFoundError,
  FilesystemBackend,
  FilesystemError,
  type FilesystemOptionalOperation,
  type FilesystemOptionalOperations,
  type FilesystemProvider,
  FilesystemSecurityError,
  requireFilesystemOperations,
  resolveFilesystem,
} from "loopzero-sdk/filesystem";

import { isForbiddenAtAnyDepth } from "../path-scope.js";
import { anchorPath } from "./base-dir.js";

/** A backend narrowed to the optional operations a tool checked for. */
export type BackendWith<Op extends FilesystemOptionalOperation> = FilesystemBackend &
  Pick<FilesystemOptionalOperations, Op>;

/**
 * Fail the factory call when `provider` is a concrete backend that lacks one of `operations`.
 * A per-request resolver cannot be inspected until it runs, so {@link resolveBackendWith} repeats
 * the check on every call.
 */
export function assertProviderOperations(
  provider: FilesystemProvider | undefined,
  operations: readonly FilesystemOptionalOperation[],
  tool: string,
): void {
  if (provider instanceof FilesystemBackend) {
    requireFilesystemOperations(provider, operations, tool);
  }
}

/** Resolve `provider` for this call and require `operations` before any work starts. */
export async function resolveBackendWith<Op extends FilesystemOptionalOperation>(
  provider: FilesystemProvider,
  ctx: unknown,
  operations: readonly Op[],
  tool: string,
): Promise<BackendWith<Op>> {
  const backend = await resolveFilesystem(provider, ctx ?? {});
  requireFilesystemOperations(backend, operations, tool);
  return backend;
}

/**
 * Lexical confinement, with no disk access: anchor `path` at `base`, require the result inside
 * `projectRoot`, and return it as the `/`-separated path relative to `projectRoot` that the backend
 * receives (`"."` for the root itself). `null` means the path escapes or carries a control
 * character.
 */
export function backendRelativePath(
  projectRoot: string,
  base: string,
  path: string,
): string | null {
  const absolute = confineLexically(projectRoot, base, path);
  return absolute === null ? null : toBackendPath(projectRoot, absolute);
}

/** NUL, C0 control characters and DEL: refused in any path, as `safePathJoin` refuses them. */
function hasControlCharacter(path: string): boolean {
  for (let i = 0; i < path.length; i += 1) {
    const code = path.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * Anchor `path` at `base` and return the absolute result when it stays at or inside
 * `projectRoot`, judged on the strings alone; `null` when it escapes or carries a control
 * character.
 *
 * Deliberately not `safePathJoin`: that one resolves symlinks on the LOCAL disk (`realpathSync`),
 * which is the right question for local storage and the wrong one here. With a backend configured
 * the local disk is not the storage, a local symlink says nothing about the remote tree, and the
 * tool must not touch the disk at all. Symlink escape on the storage side is the backend's to
 * refuse, as its `FilesystemSecurityError`.
 */
export function confineLexically(projectRoot: string, base: string, path: string): string | null {
  if (hasControlCharacter(path)) return null;
  const root = resolve(projectRoot);
  const absolute = resolve(anchorPath(base, path));
  const rel = relative(root, absolute);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return absolute;
}

/** An absolute path already confined to `projectRoot`, as the `/`-separated relative path a backend
 *  receives (`"."` for the root itself). */
export function toBackendPath(projectRoot: string, absolute: string): string {
  return relative(projectRoot, absolute).split(sep).join("/") || ".";
}

/** Outcome of {@link readBytesWithinBudget}. Each tool maps the failures to its own error codes. */
export type BackendBytesOutcome =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: "not_found" | "not_a_file" | "path_traversal" }
  | {
      readonly ok: false;
      readonly reason: "too_large";
      readonly bytes: number;
      readonly limit: number;
    }
  | { readonly ok: false; readonly reason: "unreadable"; readonly message: string };

/**
 * Read one file's bytes through the backend under a size cap: `stat` first, so a file over the cap
 * is refused without being transferred, then the length actually returned is checked again,
 * because a remote file can grow between the two calls. Typed backend errors become outcomes;
 * anything untyped propagates.
 */
export async function readBytesWithinBudget(
  backend: BackendWith<"readFileBytes">,
  path: string,
  maxBytes: number,
): Promise<BackendBytesOutcome> {
  try {
    const stat = await backend.stat(path);
    if (!stat.isFile) return { ok: false, reason: "not_a_file" };
    // `>` and not `>=`: a file of exactly the limit fits, as on the local path.
    if (stat.size > maxBytes) {
      return { ok: false, reason: "too_large", bytes: stat.size, limit: maxBytes };
    }
    const bytes = await backend.readFileBytes(path);
    if (bytes.byteLength > maxBytes) {
      return { ok: false, reason: "too_large", bytes: bytes.byteLength, limit: maxBytes };
    }
    return { ok: true, bytes };
  } catch (err) {
    if (err instanceof FileNotFoundError) return { ok: false, reason: "not_found" };
    if (err instanceof FilesystemSecurityError) return { ok: false, reason: "path_traversal" };
    if (err instanceof FilesystemError) {
      return { ok: false, reason: "unreadable", message: err.message };
    }
    throw err;
  }
}

/** Where a tool's backend read comes from: the provider, the call's context, and the tool. */
export interface BackendSource {
  readonly filesystem: FilesystemProvider;
  readonly ctx: unknown;
  readonly toolName: string;
  readonly projectRoot: string;
}

/** The error codes one reader tool reports for the outcomes of a bounded backend read. */
export interface BoundedReadCodes<Code extends string> {
  readonly tooLarge: Code;
  readonly unreadable: Code;
  readonly notAFile: Code;
}

/** A failure envelope body, before the tool attaches the input path. */
export interface BoundedReadFailure<Code extends string> {
  ok: false;
  error: Code | "not_found" | "path_traversal";
  [extra: string]: unknown;
}

/** Outcome of {@link readBoundedViaBackend}, shaped like the reader tools' local read outcome. */
export type BoundedReadOutcome<Code extends string> =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly failure: BoundedReadFailure<Code> };

/**
 * The guards every binary reader applies before its backend is reached: lexical confinement to
 * `projectRoot` and the any-depth secret check. Returns the backend path, or `null` for a path the
 * tool must refuse as `path_traversal`.
 */
export function confinedReaderTarget(projectRoot: string, path: string): string | null {
  if (isForbiddenAtAnyDepth(path)) return null;
  return backendRelativePath(projectRoot, projectRoot, path);
}

/**
 * Resolve the backend for this call (requiring `readFileBytes`), read `target` under `maxBytes`
 * through {@link readBytesWithinBudget}, and map each failure to the tool's own codes: a missing
 * file is `not_found`, a backend boundary refusal `path_traversal`, and an I/O failure carries the
 * backend's message.
 */
async function readBoundedViaBackend<Code extends string>(
  source: BackendSource,
  target: string,
  maxBytes: number,
  codes: BoundedReadCodes<Code>,
): Promise<BoundedReadOutcome<Code>> {
  const backend = await resolveBackendWith(
    source.filesystem,
    source.ctx,
    ["readFileBytes"],
    source.toolName,
  );
  const outcome = await readBytesWithinBudget(backend, target, maxBytes);
  if (outcome.ok) return outcome;
  switch (outcome.reason) {
    case "too_large":
      return {
        ok: false,
        failure: {
          ok: false,
          error: codes.tooLarge,
          bytes: outcome.bytes,
          limit_bytes: outcome.limit,
        },
      };
    case "unreadable":
      return {
        ok: false,
        failure: { ok: false, error: codes.unreadable, message: outcome.message },
      };
    case "not_a_file":
      return { ok: false, failure: { ok: false, error: codes.notAFile } };
    default:
      return { ok: false, failure: { ok: false, error: outcome.reason } };
  }
}

/**
 * The last step every binary reader shares, whichever storage it read from: a string is a guard's
 * refusal already in its final envelope, a failed read gets the input path attached, and the
 * bytes of a successful one go to the tool's engine.
 */
export async function settleBinaryRead(
  outcome:
    | string
    | { readonly ok: true; readonly bytes: Uint8Array }
    | { readonly ok: false; readonly failure: object },
  path: string,
  extract: (bytes: Uint8Array) => Promise<object>,
): Promise<string> {
  if (typeof outcome === "string") return outcome;
  if (!outcome.ok) return JSON.stringify({ ...outcome.failure, path });
  return JSON.stringify(await extract(outcome.bytes));
}

/**
 * Fail the factory call of a binary reader whose concrete backend cannot read bytes (see
 * {@link assertProviderOperations}).
 */
export function assertReaderBackend(provider: FilesystemProvider | undefined, tool: string): void {
  assertProviderOperations(provider, ["readFileBytes"], tool);
}

/** What one reader tool contributes to {@link readBinaryViaBackend}. */
export interface BinaryReaderSpec<Code extends string, Accepted> {
  readonly codes: BoundedReadCodes<Code>;
  /** A refusal decided from the path alone (an unsupported extension), checked after the guards. */
  readonly precheck?: (path: string) => string | null;
  /** Check the bytes read (a file signature) and turn them into the tool's read outcome. */
  readonly accept: (bytes: Uint8Array) => Accepted;
}

/**
 * The whole backend read of a binary reader tool, in the local path's order: confinement and the
 * secret guard (`path_traversal`), the tool's own path check, the bounded read, then the tool's
 * check of the bytes. A refusal from the first two comes back as its final JSON string.
 */
export async function readBinaryViaBackend<Code extends string, Accepted>(
  source: BackendSource,
  path: string,
  maxBytes: number,
  spec: BinaryReaderSpec<Code, Accepted>,
): Promise<string | Accepted | { readonly ok: false; readonly failure: BoundedReadFailure<Code> }> {
  const target = confinedReaderTarget(source.projectRoot, path);
  if (target === null) return JSON.stringify({ ok: false, error: "path_traversal", path });
  const refused = spec.precheck?.(path) ?? null;
  if (refused !== null) return refused;
  const outcome = await readBoundedViaBackend(source, target, maxBytes, spec.codes);
  return outcome.ok ? spec.accept(outcome.bytes) : outcome;
}
