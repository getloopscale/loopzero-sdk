/**
 * `read_pdf` — let the agent read the text of a PDF in the project.
 *
 * ## Why this is a built-in
 *
 * A PDF is the one common document an agent cannot read with `read_file`: the bytes are a
 * compressed object graph, not text. The confinement is the same as `view_image`'s and is the part
 * worth reviewing once: a document reader that honours any path is a file exfiltration primitive.
 *
 * ## The engine
 *
 * Text extraction is delegated to `unpdf`, an OPTIONAL peer loaded lazily on the first call, so a
 * consumer of the other tools never pays for it. Its absence is a typed `pdf_engine_missing`
 * result naming the install command, never a throw. A consumer can pass `extractText` to use any
 * other engine; the envelope stays the same.
 *
 * ## Result shape
 *
 *   - `{ ok: true, path, pages, chars, truncated, text }` — `chars` is the length of the whole
 *     extracted text; `text` is cut at `maxChars` and `truncated` says whether it was.
 *   - `{ ok: false, error: "path_traversal" | "not_found" | "not_a_pdf" | "pdf_too_large" |
 *     "pdf_unreadable" | "pdf_engine_missing", path, … }`
 */

import { closeSync, fstatSync, openSync, readSync } from "node:fs";

import type { CustomTool } from "loopzero-sdk";
import { Tool } from "loopzero-sdk";
import type { FilesystemProvider } from "loopzero-sdk/filesystem";
import { z } from "zod";

import {
  assertReaderBackend,
  readBinaryViaBackend,
  settleBinaryRead,
} from "./internal/backend-files.js";
import { safePathJoin } from "./internal/path-guard.js";
import { parseReaderLimits } from "./internal/reader-limits.js";
import { localReaderRefusal } from "./path-scope.js";

/** Default ceiling on the file read, in bytes on disk: 10 MB. */
const DEFAULT_MAX_PDF_BYTES = 10 * 1024 * 1024;

/** Default ceiling on the text returned to the model, in characters. */
const DEFAULT_MAX_PDF_CHARS = 100_000;

/** Every PDF starts with this header; anything else is refused before the engine sees it. */
const PDF_MAGIC = "%PDF-";

const INSTALL_COMMAND = "npm install unpdf";

/** The engine contract: PDF bytes in, page count and text out. */
type PdfTextExtractor = (bytes: Uint8Array) => Promise<{ pages: number; text: string }>;

/**
 * Options for {@link createReadPdfTool}.
 *
 * @public
 */
export interface CreateReadPdfToolOptions {
  /** Root the tool reads from. Every path is resolved inside it. */
  projectRoot: string;
  /** Name exposed to the model. Omitted ⇒ `read_pdf`. */
  name?: string;
  /** Description exposed to the model. Omitted ⇒ the literal below. */
  description?: string;
  /** Ceiling on the file size in bytes. Omitted ⇒ {@link DEFAULT_MAX_PDF_BYTES}. */
  maxBytes?: number;
  /** Ceiling on the returned text in characters. Omitted ⇒ {@link DEFAULT_MAX_PDF_CHARS}. */
  maxChars?: number;
  /** Engine that turns the bytes into text. Omitted ⇒ the optional peer `unpdf`, loaded lazily. */
  extractText?: PdfTextExtractor;
  /**
   * Read the PDF from this backend (or per-request resolver) instead of the local disk, which is
   * then never touched. Needs the optional `readFileBytes` operation. Confinement to `projectRoot`
   * and `maxBytes` still apply (`TOOL_BUILTIN_CONTRACT.md` § 3). Omitted ⇒ the local read.
   */
  filesystem?: FilesystemProvider;
}

type PdfErrorCode =
  | "path_traversal"
  | "not_found"
  | "not_a_pdf"
  | "pdf_too_large"
  | "pdf_unreadable"
  | "pdf_engine_missing";

interface ReadPdfOk {
  ok: true;
  path: string;
  pages: number;
  chars: number;
  truncated: boolean;
  text: string;
}

/** A failure before the path is attached: the read helper does not know the input path. */
interface PdfFailureBody {
  ok: false;
  error: PdfErrorCode;
  [extra: string]: unknown;
}

type ReadPdfFailure = PdfFailureBody & { path: string };

/**
 * Read the text of a PDF inside the project root.
 *
 * @public
 */
export function createReadPdfTool(options: CreateReadPdfToolOptions): CustomTool {
  const { projectRoot, filesystem } = options;
  const limits = parseReaderLimits("createReadPdfTool", options, {
    maxBytes: DEFAULT_MAX_PDF_BYTES,
    maxChars: DEFAULT_MAX_PDF_CHARS,
  });
  const extract = options.extractText;
  const toolName = options.name ?? "read_pdf";
  assertReaderBackend(filesystem, toolName);

  return Tool.create({
    name: toolName,
    description:
      options.description ??
      "Read the text of a PDF file in the project. Returns the page count and the text, cut at a character limit.",
    inputSchema: z.object({
      path: z.string().describe("Path to the PDF, relative to the project root."),
    }),
    handler: async (input: { path: string }, ctx?: unknown): Promise<string> =>
      settleBinaryRead(
        filesystem === undefined
          ? readPdfLocally(projectRoot, input.path, limits.maxBytes)
          : await readBinaryViaBackend(
              { filesystem, ctx, toolName, projectRoot },
              input.path,
              limits.maxBytes,
              PDF_BACKEND_READ,
            ),
        input.path,
        (bytes) => extractWithin(bytes, input.path, limits.maxChars, extract),
      ),
  }) as unknown as CustomTool;
}

/** The local read path, unchanged: the shared guards in `view_image`'s order, then a join that can
 *  no longer throw outside the envelope. A guard's refusal comes back as its final string. */
function readPdfLocally(projectRoot: string, path: string, maxBytes: number): ReadOutcome | string {
  return (
    localReaderRefusal(path, projectRoot) ??
    readWithinBudget(safePathJoin(projectRoot, path), maxBytes)
  );
}

type ReadOutcome =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly failure: PdfFailureBody };

/**
 * Sizes, reads and checks one file through a single descriptor (CodeQL js/file-system-race #22):
 * the size cap must describe the bytes actually returned, so the read is bounded by the size the
 * descriptor reported, and a file that grows after `fstat` cannot push past the cap.
 */
function readWithinBudget(absolute: string, maxBytes: number): ReadOutcome {
  const opened = openForRead(absolute);
  if (!opened.ok) return opened;
  const { fd } = opened;
  try {
    const stat = fstatSync(fd);
    // A directory named `x.pdf` opens on Linux; it is still not a PDF.
    if (!stat.isFile()) return { ok: false, failure: { ok: false, error: "not_a_pdf" } };
    // `>` and not `>=`: a file of exactly the limit fits.
    if (stat.size > maxBytes) {
      return {
        ok: false,
        failure: { ok: false, error: "pdf_too_large", bytes: stat.size, limit_bytes: maxBytes },
      };
    }
    const buffer = Buffer.alloc(stat.size);
    const bytes = new Uint8Array(buffer.subarray(0, readSync(fd, buffer, 0, stat.size, 0)));
    return checkPdfMagic(bytes);
  } finally {
    closeSync(fd);
  }
}

/** Refuse bytes that do not start with the PDF header, before any engine sees them. */
function checkPdfMagic(bytes: Uint8Array): ReadOutcome {
  if (Buffer.from(bytes.subarray(0, PDF_MAGIC.length)).toString("latin1") !== PDF_MAGIC) {
    return { ok: false, failure: { ok: false, error: "not_a_pdf" } };
  }
  return { ok: true, bytes };
}

/** How this tool reads through a backend: its failure codes and its PDF header check. */
const PDF_BACKEND_READ = {
  codes: { tooLarge: "pdf_too_large", unreadable: "pdf_unreadable", notAFile: "not_a_pdf" },
  accept: checkPdfMagic,
} as const;

/**
 * Opens the file, telling a missing file (`not_found`, which the model answers with another path)
 * apart from one it may not read (`pdf_unreadable` with the system's message).
 */
function openForRead(
  absolute: string,
): { readonly ok: true; readonly fd: number } | Extract<ReadOutcome, { ok: false }> {
  try {
    return { ok: true, fd: openSync(absolute, "r") };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: false, failure: { ok: false, error: "not_found" } };
    }
    return { ok: false, failure: { ok: false, error: "pdf_unreadable", message: messageOf(err) } };
  }
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Runs the engine and cuts its text, mapping every engine failure to a typed result. */
async function extractWithin(
  bytes: Uint8Array,
  path: string,
  maxChars: number,
  injected: PdfTextExtractor | undefined,
): Promise<ReadPdfOk | ReadPdfFailure> {
  const engine = injected ? { ok: true as const, extract: injected } : await loadUnpdf();
  if (!engine.ok) {
    return {
      ok: false,
      error: "pdf_engine_missing",
      path,
      install: INSTALL_COMMAND,
      message: engine.message,
    };
  }
  let extracted: { pages: number; text: string };
  try {
    extracted = await engine.extract(bytes);
  } catch (err) {
    return { ok: false, error: "pdf_unreadable", path, message: messageOf(err) };
  }
  const { pages, text } = extracted;
  return {
    ok: true,
    path,
    pages,
    chars: text.length,
    truncated: text.length > maxChars,
    text: text.slice(0, maxChars),
  };
}

/**
 * Loads the optional `unpdf` peer, or the reason it could not be loaded.
 *
 * Any load failure counts, not only a missing module: an ESM-only package required from the CJS
 * build on an older Node fails differently, and the caller's answer is the same install hint. The
 * cause is kept in `message` so a broken install is not reported as a merely absent one. Nothing is
 * cached, so installing the peer mid-session takes effect on the next call.
 */
async function loadUnpdf(): Promise<
  | { readonly ok: true; readonly extract: PdfTextExtractor }
  | { readonly ok: false; readonly message: string }
> {
  try {
    const unpdf = await import("unpdf");
    return {
      ok: true,
      extract: async (bytes) => {
        const { totalPages, text } = await unpdf.extractText(bytes, { mergePages: true });
        return { pages: totalPages, text };
      },
    };
  } catch (err) {
    return { ok: false, message: messageOf(err) };
  }
}
