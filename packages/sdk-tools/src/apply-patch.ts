/**
 * `apply_patch` — built-in tool for coding agents.
 *
 * Codex's V4A patch grammar (`*** Begin Patch` … `*** End Patch`): `*** Add/Update/Delete File:`, an
 * optional `*** Move to:`, and `@@`-anchored `+`/`-`/context hunks matched with a context-tolerant ladder
 * (exact → rstrip → trim → unicode). See `internal/v4a-patch.ts` for the parser + matcher.
 *
 * Applied STRICTLY atomically: the whole patch is planned (every file read + new content computed + path
 * security-checked) before ANY write. A parse error, context mismatch, or path violation anywhere ⇒ typed
 * error and ZERO writes (stronger than Codex, which writes file-by-file and can leave partial writes).
 *
 * Return shape (always a JSON string — never throws on a bad patch):
 *   - `{ ok: true, files_patched: string[] }`
 *   - `{ ok: false, error: 'parse_error' | 'path_traversal' | 'forbidden_path' | 'not_found' |
 *        'patch_failed' | 'duplicate_target' | 'file_exists' | 'read_only' | 'io_error' }`
 *
 * Security/robustness (M18 review): forbidden secrets (`.env`/`.git`/`node_modules`/`.loopscale`) are blocked
 * at ANY path depth and against absolute-path spelling; a file touched by two hunks is rejected
 * (`duplicate_target`); Add over an existing file is rejected (`file_exists`); Delete of a missing file
 * is `not_found`; any unexpected fs error maps to `io_error` (the handler never throws).
 *
 * Storage: the local `projectRoot` by default, or an injected `filesystem` provider. Planning and
 * execution are written once against a small {@link PatchStore}; the two stores differ only in how
 * a path is resolved and how each planned operation reaches storage.
 */

import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, relative } from "node:path";
import type { CustomTool } from "loopzero-sdk";
import { Tool } from "loopzero-sdk";
import {
  FileNotFoundError,
  type FilesystemProvider,
  FilesystemSecurityError,
} from "loopzero-sdk/filesystem";
import { z } from "zod";
import {
  assertProviderOperations,
  type BackendWith,
  confineLexically,
  resolveBackendWith,
  toBackendPath,
} from "./internal/backend-files.js";
import { anchorPath, resolveBaseDir } from "./internal/base-dir.js";
import {
  assertNoSymlinkEscape,
  ForbiddenPathError,
  isForbiddenPath,
  PathTraversalError,
  safePathJoin,
} from "./internal/path-guard.js";
import { applyUpdateChunks, parseV4A, type V4AHunk, V4APatchError } from "./internal/v4a-patch.js";

/** Options for {@link createApplyPatchTool}. */
export interface CreateApplyPatchToolOptions {
  /** M76 — name exposed to the model. Omitted => today's literal (additive). The name is a contract:
   *  the approval key, what the model sees and what telemetry records. */
  name?: string;
  /** M76 — description exposed to the model. Omitted => today's literal (additive). */
  description?: string;
  /** Absolute path to the project root. Every hunk path is gated against this boundary. */
  projectRoot: string;
  /**
   * Base for relative paths in the model's input. Default: `projectRoot`.
   * Must be `projectRoot` or a directory inside it; anything else throws at construction.
   * `projectRoot` stays the boundary every resolved path is checked against.
   */
  baseDir?: string;
  /**
   * Optional pluggable filesystem backend (`loopzero-sdk/filesystem`), or a per-request resolver.
   * When provided, every read, existence check, write, delete and move of the patch goes through
   * it and the local disk is never touched; omitted ⇒ the local `projectRoot` path, unchanged.
   *
   * Each hunk path is anchored at `baseDir`, confined lexically to `projectRoot` and checked for
   * forbidden segments, then handed to the backend relative to `projectRoot`; the backend applies
   * its own boundary (symlinks included) on top. The backend must implement the optional
   * operations `deleteFile` and `rename`: a concrete backend without them fails this factory call,
   * and a resolver that returns one fails the tool call before anything is read, both with
   * `FilesystemUnsupportedOperationError`. A read-only backend refuses the patch as `read_only`
   * with zero writes.
   */
  filesystem?: FilesystemProvider;
}

/** The optional backend operations a patch can need: Delete File, and Move to. */
const BACKEND_OPERATIONS = ["deleteFile", "rename"] as const;

/**
 * Build the `apply_patch` tool over Codex's V4A patch grammar — one call that adds, updates, deletes
 * and moves several files at once.
 *
 * Prefer it to a run of {@link createEditFileTool} calls when a change spans files, because the whole
 * patch is planned before anything is written: every file read, every new content computed and every
 * path security-checked first, and any failure aborts with zero writes. A sequence of `edit_file`
 * calls has no such property — the third can fail with the first two already on disk. The price is
 * that it leaves no backup, where `edit_file` writes a `.bak`.
 *
 * Refusals: `parse_error`, `path_traversal`, `forbidden_path` (checked at every path segment here,
 * not just the first), `not_found`, `patch_failed` (context did not match), `duplicate_target` (two
 * hunks touching one file, which would silently lose the earlier edit), `file_exists` (Add over an
 * existing file), `read_only` (a read-only `filesystem` backend) and `io_error` for anything the
 * filesystem raises during the write phase.
 */
export function createApplyPatchTool(opts: CreateApplyPatchToolOptions): CustomTool {
  const { projectRoot, filesystem } = opts;
  const baseDir = resolveBaseDir("createApplyPatchTool", projectRoot, opts.baseDir);
  const toolName = opts.name ?? "apply_patch";
  assertProviderOperations(filesystem, BACKEND_OPERATIONS, toolName);

  return Tool.create({
    name: toolName,
    description:
      opts.description ??
      "Apply a Codex-style V4A patch. The patch is `*** Begin Patch` … `*** End Patch` wrapping one or " +
        "more hunks: `*** Add File: <path>` (then `+`lines), `*** Delete File: <path>`, or `*** Update " +
        "File: <path>` (optional `*** Move to: <path>`) with `@@`-anchored `+` (add) / `-` (remove) / ` ` " +
        "(context) lines. Read a file first so your context/removed lines match. Applied atomically — a " +
        "mismatch anywhere aborts the whole patch with zero writes; each path is security-checked. Returns " +
        "{ ok, files_patched } or { ok: false, error }.",
    inputSchema: z.object({
      patch: z.string().min(1).describe("V4A patch: *** Begin Patch … *** End Patch."),
    }),
    handler: async ({ patch }, ctx) => {
      if (filesystem === undefined) return applyV4APatch(localStore(projectRoot, baseDir), patch);
      const backend = await resolveBackendWith(filesystem, ctx, BACKEND_OPERATIONS, toolName);
      if (backend.readOnly) return JSON.stringify({ ok: false, error: "read_only" });
      return applyV4APatch(backendStore(backend, projectRoot, baseDir), patch);
    },
  });
}

/**
 * One planned mutation, in a store's own path space. An `update` without a move is a `write`; a
 * move carries the new content so a store can rename and rewrite, or write and remove.
 */
type PatchOp =
  | { kind: "write"; target: string; content: string }
  | { kind: "delete"; target: string }
  | { kind: "move"; from: string; to: string; content: string };

type Refusal = { error: string };

type PlanResult = { ops: PatchOp[]; patched: string[] } | Refusal;

/** Where a patch is read from and applied to. */
interface PatchStore {
  /** Resolve and security-check a hunk path into this store's path space, or refuse it. */
  scope(file: string): { target: string } | Refusal;
  /** Does `target` exist (any type)? */
  exists(target: string, file: string): Promise<boolean>;
  /** The UTF-8 content of `target`, or `undefined` when it does not exist. */
  read(target: string, file: string): Promise<string | undefined>;
  /** Apply the planned operations in order. */
  execute(ops: PatchOp[]): Promise<void>;
}

/** A backend refused a path during planning (its own boundary, e.g. a symlink escape). */
class BackendPathRefused extends Error {
  constructor(readonly file: string) {
    super(`filesystem backend refused path: ${file}`);
    this.name = "BackendPathRefused";
  }
}

async function applyV4APatch(store: PatchStore, patch: string): Promise<string> {
  let hunks: V4AHunk[];
  try {
    hunks = parseV4A(patch);
  } catch (err) {
    const detail = err instanceof V4APatchError ? err.message : String(err);
    return JSON.stringify({ ok: false, error: "parse_error", detail });
  }
  // Plan (verify) the WHOLE patch before any write; then execute. First failure ⇒ zero writes. An
  // unexpected fs error during execute maps to a typed `io_error` (honors the always-JSON contract).
  try {
    const plan = await buildPlan(store, hunks);
    if ("error" in plan) return plan.error;
    await store.execute(plan.ops);
    return JSON.stringify({ ok: true, files_patched: plan.patched });
  } catch (err) {
    if (err instanceof BackendPathRefused) {
      return JSON.stringify({ ok: false, error: "path_traversal", path: err.file });
    }
    return JSON.stringify({
      ok: false,
      error: "io_error",
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

/** The file paths a hunk mutates (a move touches both its source and destination). */
function hunkTargets(hunk: V4AHunk): string[] {
  if (hunk.kind === "update" && hunk.movePath) return [hunk.path, hunk.movePath];
  return [hunk.path];
}

/** Read + compute + path-check every hunk into a write plan (no writes). First failure aborts. A file
 *  touched by two hunks is rejected (Codex forbids editing the same file twice — otherwise the second
 *  read sees the original and the first edit is silently lost). */
async function buildPlan(store: PatchStore, hunks: V4AHunk[]): Promise<PlanResult> {
  const dup = firstDuplicateTarget(hunks);
  if (dup !== null) {
    return { error: JSON.stringify({ ok: false, error: "duplicate_target", path: dup }) };
  }
  const ops: PatchOp[] = [];
  const patched: string[] = [];
  for (const hunk of hunks) {
    const planned = await planHunk(store, hunk);
    if ("error" in planned) return planned;
    ops.push(planned.op);
    patched.push(hunk.kind === "update" ? (hunk.movePath ?? hunk.path) : hunk.path);
  }
  return { ops, patched };
}

/** The first path touched by two hunks (Codex forbids editing the same file twice), or null. */
function firstDuplicateTarget(hunks: V4AHunk[]): string | null {
  const seen = new Set<string>();
  for (const hunk of hunks) {
    for (const t of hunkTargets(hunk)) {
      if (seen.has(t)) return t;
      seen.add(t);
    }
  }
  return null;
}

/** Plan one hunk (Codex Hunk-kind dispatch) into one operation, or an error JSON string. */
async function planHunk(store: PatchStore, hunk: V4AHunk): Promise<{ op: PatchOp } | Refusal> {
  const scope = store.scope(hunk.path);
  if ("error" in scope) return scope;
  if (hunk.kind === "add") {
    // Codex rejects Add over an existing file — never silently clobber.
    if (await store.exists(scope.target, hunk.path)) {
      return { error: JSON.stringify({ ok: false, error: "file_exists", path: hunk.path }) };
    }
    return { op: { kind: "write", target: scope.target, content: hunk.content } };
  }
  if (hunk.kind === "delete") {
    if (!(await store.exists(scope.target, hunk.path))) {
      return { error: JSON.stringify({ ok: false, error: "not_found", path: hunk.path }) };
    }
    return { op: { kind: "delete", target: scope.target } };
  }
  return planUpdate(store, hunk, scope.target);
}

/** Plan an Update hunk: read the OLD file, compute the new content, then write-in-place or move. */
async function planUpdate(
  store: PatchStore,
  hunk: Extract<V4AHunk, { kind: "update" }>,
  target: string,
): Promise<{ op: PatchOp } | Refusal> {
  const content = await store.read(target, hunk.path);
  if (content === undefined) {
    return { error: JSON.stringify({ ok: false, error: "not_found", path: hunk.path }) };
  }
  let updated: string;
  try {
    updated = applyUpdateChunks(content, hunk.path, hunk.chunks);
  } catch (err) {
    if (err instanceof V4APatchError) {
      return {
        error: JSON.stringify({
          ok: false,
          error: "patch_failed",
          path: hunk.path,
          detail: err.message,
        }),
      };
    }
    throw err;
  }
  if (!hunk.movePath) return { op: { kind: "write", target, content: updated } };
  const dest = store.scope(hunk.movePath);
  if ("error" in dest) return dest;
  return { op: { kind: "move", from: target, to: dest.target, content: updated } };
}

/** The local `projectRoot` store: absolute paths, `node:fs/promises`, symlink-checked scope. */
function localStore(projectRoot: string, baseDir: string): PatchStore {
  return {
    scope: (file) => {
      const scoped = v4aScope(projectRoot, baseDir, file);
      return "error" in scoped ? scoped : { target: scoped.abs };
    },
    exists: (abs) => pathExists(abs),
    read: async (abs) => {
      try {
        return await readFile(abs, "utf-8");
      } catch (err) {
        if ((err as { code?: string }).code === "ENOENT") return undefined;
        throw err;
      }
    },
    execute: async (ops) => {
      for (const op of ops) {
        if (op.kind === "delete") {
          await rm(op.target, { force: true });
        } else if (op.kind === "write") {
          await writeLocal(op.target, op.content);
        } else {
          // transform-then-rename: write the new content to the destination, remove the original.
          await writeLocal(op.to, op.content);
          await rm(op.from, { force: true });
        }
      }
    },
  };
}

async function writeLocal(abs: string, content: string): Promise<void> {
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, content, "utf-8");
}

/** Does a path exist (any type)? */
async function pathExists(abs: string): Promise<boolean> {
  try {
    await stat(abs);
    return true;
  } catch {
    return false;
  }
}

/**
 * The injected-backend store: `projectRoot`-relative paths, every operation through the backend.
 * Scope is checked lexically (no disk access, see `confineLexically`) and the backend's own boundary
 * refusals surface as
 * `path_traversal`. A move is a backend `rename` followed by a write of the new content.
 */
function backendStore(
  backend: BackendWith<"deleteFile" | "rename">,
  projectRoot: string,
  baseDir: string,
): PatchStore {
  const refusedAs = (file: string) => (err: unknown) => {
    if (err instanceof FilesystemSecurityError) throw new BackendPathRefused(file);
    throw err;
  };
  return {
    scope: (file) => {
      const abs = confineLexically(projectRoot, baseDir, file);
      if (abs === null) {
        return { error: JSON.stringify({ ok: false, error: "path_traversal", path: file }) };
      }
      return (
        forbiddenRefusal(projectRoot, file, abs) ?? { target: toBackendPath(projectRoot, abs) }
      );
    },
    exists: (target, file) => backend.exists(target).catch(refusedAs(file)),
    read: (target, file) =>
      backend.readFile(target).catch((err: unknown) => {
        if (err instanceof FileNotFoundError) return undefined;
        return refusedAs(file)(err);
      }),
    execute: async (ops) => {
      for (const op of ops) {
        if (op.kind === "delete") {
          await backend.deleteFile(op.target);
        } else if (op.kind === "write") {
          await backend.writeFile(op.target, op.content);
        } else {
          await backend.rename(op.from, op.to);
          await backend.writeFile(op.to, op.content);
        }
      }
    },
  };
}

/** Sensitive path segments — secret-bearing dirs/files that must never be written at ANY depth. */
const FORBIDDEN_SEGMENTS = new Set([".env", ".git", "node_modules", ".loopscale"]);

/** Any-segment forbidden check on a PROJECT-RELATIVE path. `isForbiddenPath` only inspects the first
 *  segment (so a nested `sub/.git/hooks/…` or an absolute `<root>/.env` slips past); a writing tool must
 *  block a sensitive segment at any depth. */
function isForbiddenRel(rel: string): boolean {
  return rel
    .split(/[/\\]/)
    .filter(Boolean)
    .some((s) => s !== ".env.example" && (FORBIDDEN_SEGMENTS.has(s) || /^\.env\./.test(s)));
}

/** Security-check a hunk path against the project root; returns the resolved abs path or an error JSON
 *  string. Resolves FIRST (rejecting traversal/symlink/absolute escape), then checks the resulting
 *  project-relative path for a forbidden segment at any depth (closes the nested/absolute `.env` hole). */
function v4aScope(projectRoot: string, baseDir: string, file: string): { abs: string } | Refusal {
  let abs: string;
  try {
    abs = safePathJoin(projectRoot, anchorPath(baseDir, file));
    assertNoSymlinkEscape(abs, projectRoot);
  } catch (err) {
    if (err instanceof PathTraversalError || err instanceof ForbiddenPathError) {
      return { error: JSON.stringify({ ok: false, error: "path_traversal", path: file }) };
    }
    throw err;
  }
  return forbiddenRefusal(projectRoot, file, abs) ?? { abs };
}

/** The `forbidden_path` refusal for a hunk path already confined to `projectRoot`, or null. Checks the
 *  model's spelling and the resolved project-relative path, at any segment depth. */
function forbiddenRefusal(projectRoot: string, file: string, abs: string): Refusal | null {
  if (isForbiddenPath(file) || isForbiddenRel(relative(projectRoot, abs))) {
    return { error: JSON.stringify({ ok: false, error: "forbidden_path", path: file }) };
  }
  return null;
}
