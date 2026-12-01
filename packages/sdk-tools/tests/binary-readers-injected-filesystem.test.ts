/**
 * `view_image`, `read_pdf` and `extract_document` with an injected `filesystem` provider: the bytes
 * come from the backend's `readFileBytes`, the local disk is never touched, and confinement, the
 * size caps and the capability check hold whichever backend is configured.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { ToolResultContentBlock } from "loopzero-sdk";
import { FilesystemUnsupportedOperationError } from "loopzero-sdk/filesystem";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createExtractDocumentTool } from "../src/extract-document.js";
import { createReadPdfTool } from "../src/read-pdf.js";
import { createViewImageTool } from "../src/view-image.js";
import { FourMethodFilesystem, MemoryFilesystem } from "./memory-filesystem.js";

const diskCalls = vi.hoisted(() => [] as string[]);
vi.mock("node:fs", async (importOriginal) => {
  const { recordingModule } = await import("./disk-access-recorder.js");
  return recordingModule(await importOriginal<object>(), "fs", diskCalls);
});
vi.mock("node:fs/promises", async (importOriginal) => {
  const { recordingModule } = await import("./disk-access-recorder.js");
  return recordingModule(await importOriginal<object>(), "fs/promises", diskCalls);
});

/** A root that does not exist on this machine: a tool that read the disk would find nothing. */
const PROJECT_ROOT = "/nonexistent-loopzero-reader-root";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const PDF_BYTES = new Uint8Array(readFileSync(join(FIXTURES, "hello.pdf")));
const DOCX_BYTES = new Uint8Array(readFileSync(join(FIXTURES, "hello.docx")));
const PNG_BYTES = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  ),
);

type AnyTool = { handler: (input: { path: string }, ctx: never) => unknown };

/** The handler's output: image blocks for a successful `view_image`, a JSON string otherwise. */
const output = async (tool: AnyTool, path: string) =>
  (await tool.handler({ path }, {} as never)) as string | ToolResultContentBlock[];

const envelope = async (tool: AnyTool, path: string) =>
  JSON.parse((await output(tool, path)) as string) as Record<string, unknown>;

beforeEach(() => {
  diskCalls.length = 0;
});

describe("view_image through an injected filesystem backend", () => {
  it("shows the model the exact bytes the backend returns, reading nothing from disk", async () => {
    const fs = new MemoryFilesystem({ "shots/a.png": PNG_BYTES });
    const tool = createViewImageTool({ projectRoot: PROJECT_ROOT, filesystem: fs });

    const result = await output(tool, "shots/a.png");

    expect(result).toEqual([
      {
        type: "image",
        source: {
          type: "base64",
          media_type: "image/png",
          data: Buffer.from(PNG_BYTES).toString("base64"),
        },
      },
    ]);
    expect(fs.calls).toEqual(["stat:shots/a.png", "readFileBytes:shots/a.png"]);
    expect(diskCalls).toEqual([]);
  });

  it("refuses an image over maxBytes from the backend's stat without reading it", async () => {
    const fs = new MemoryFilesystem({ "big.png": PNG_BYTES });
    const tool = createViewImageTool({ projectRoot: PROJECT_ROOT, filesystem: fs, maxBytes: 10 });

    const result = await envelope(tool, "big.png");

    expect(result).toEqual({
      ok: false,
      error: "image_too_large",
      path: "big.png",
      bytes: PNG_BYTES.byteLength,
      limit_bytes: 10,
    });
    expect(fs.calls).toEqual(["stat:big.png"]);
  });

  it("refuses an image whose returned bytes exceed maxBytes although stat reported less", async () => {
    const fs = new MemoryFilesystem({ "grew.png": PNG_BYTES });
    fs.reportedSizes.set("grew.png", 5);
    const tool = createViewImageTool({ projectRoot: PROJECT_ROOT, filesystem: fs, maxBytes: 10 });

    const result = await envelope(tool, "grew.png");

    expect(result).toMatchObject({ ok: false, error: "image_too_large", limit_bytes: 10 });
  });

  it("refuses a path that escapes projectRoot before the backend is reached", async () => {
    const fs = new MemoryFilesystem();
    const tool = createViewImageTool({ projectRoot: PROJECT_ROOT, filesystem: fs });

    const result = await envelope(tool, "../../etc/passwd.png");

    expect(result).toEqual({ ok: false, error: "path_traversal", path: "../../etc/passwd.png" });
    expect(fs.calls).toEqual([]);
  });

  it("refuses a secret segment at any depth before the backend is reached", async () => {
    const fs = new MemoryFilesystem({ "assets/.env/logo.png": PNG_BYTES });
    const tool = createViewImageTool({ projectRoot: PROJECT_ROOT, filesystem: fs });

    const result = await envelope(tool, "assets/.env/logo.png");

    expect(result).toEqual({ ok: false, error: "path_traversal", path: "assets/.env/logo.png" });
    expect(fs.calls).toEqual([]);
  });

  it("maps the backend's own boundary refusal to path_traversal", async () => {
    const fs = new MemoryFilesystem({ "link/a.png": PNG_BYTES }, { refusedPaths: ["link/a.png"] });
    const tool = createViewImageTool({ projectRoot: PROJECT_ROOT, filesystem: fs });

    expect(await envelope(tool, "link/a.png")).toEqual({
      ok: false,
      error: "path_traversal",
      path: "link/a.png",
    });
  });

  it("answers not_found for a file the backend does not have", async () => {
    const tool = createViewImageTool({
      projectRoot: PROJECT_ROOT,
      filesystem: new MemoryFilesystem(),
    });

    expect(await envelope(tool, "missing.png")).toEqual({
      ok: false,
      error: "not_found",
      path: "missing.png",
    });
  });

  it("fails construction with FilesystemUnsupportedOperationError naming readFileBytes", () => {
    expect(() =>
      createViewImageTool({ projectRoot: PROJECT_ROOT, filesystem: new FourMethodFilesystem() }),
    ).toThrow(FilesystemUnsupportedOperationError);
  });
});

describe("read_pdf through an injected filesystem backend", () => {
  it("hands the engine the exact bytes the backend returns, reading nothing from disk", async () => {
    const fs = new MemoryFilesystem({ "docs/a.pdf": PDF_BYTES });
    const extractText = vi.fn(async (_bytes: Uint8Array) => ({ pages: 1, text: "from backend" }));
    const tool = createReadPdfTool({ projectRoot: PROJECT_ROOT, filesystem: fs, extractText });

    const result = await envelope(tool, "docs/a.pdf");

    expect(result).toEqual({
      ok: true,
      path: "docs/a.pdf",
      pages: 1,
      chars: 12,
      truncated: false,
      text: "from backend",
    });
    expect(Array.from(extractText.mock.calls[0]?.[0] ?? [])).toEqual(Array.from(PDF_BYTES));
    expect(diskCalls).toEqual([]);
  });

  it("extracts the fixture's text with the real unpdf engine through the backend", async () => {
    const fs = new MemoryFilesystem({ "hello.pdf": PDF_BYTES });
    const tool = createReadPdfTool({ projectRoot: PROJECT_ROOT, filesystem: fs });

    const result = await envelope(tool, "hello.pdf");

    expect(result).toMatchObject({ ok: true, pages: 1 });
    expect(result.text).toContain("Hello loopzero pdf");
  });

  it("refuses a PDF over maxBytes from the backend's stat without reading it", async () => {
    const fs = new MemoryFilesystem({ "big.pdf": PDF_BYTES });
    const tool = createReadPdfTool({ projectRoot: PROJECT_ROOT, filesystem: fs, maxBytes: 8 });

    const result = await envelope(tool, "big.pdf");

    expect(result).toEqual({
      ok: false,
      error: "pdf_too_large",
      path: "big.pdf",
      bytes: PDF_BYTES.byteLength,
      limit_bytes: 8,
    });
    expect(fs.calls).toEqual(["stat:big.pdf"]);
  });

  it("refuses bytes without the PDF header as not_a_pdf before the engine sees them", async () => {
    const fs = new MemoryFilesystem({ "fake.pdf": "plain text" });
    const extractText = vi.fn(async () => ({ pages: 1, text: "" }));
    const tool = createReadPdfTool({ projectRoot: PROJECT_ROOT, filesystem: fs, extractText });

    expect(await envelope(tool, "fake.pdf")).toEqual({
      ok: false,
      error: "not_a_pdf",
      path: "fake.pdf",
    });
    expect(extractText).not.toHaveBeenCalled();
  });

  it("answers not_a_pdf for a directory on the backend", async () => {
    const fs = new MemoryFilesystem({ "dir.pdf/inner.txt": "x" });
    const tool = createReadPdfTool({ projectRoot: PROJECT_ROOT, filesystem: fs });

    expect(await envelope(tool, "dir.pdf")).toEqual({
      ok: false,
      error: "not_a_pdf",
      path: "dir.pdf",
    });
  });

  it("refuses a path that escapes projectRoot before the backend is reached", async () => {
    const fs = new MemoryFilesystem();
    const tool = createReadPdfTool({ projectRoot: PROJECT_ROOT, filesystem: fs });

    expect(await envelope(tool, "../outside.pdf")).toEqual({
      ok: false,
      error: "path_traversal",
      path: "../outside.pdf",
    });
    expect(fs.calls).toEqual([]);
  });

  it("fails the call when a resolver returns a backend without readFileBytes", async () => {
    const fs = new FourMethodFilesystem();
    const tool = createReadPdfTool({ projectRoot: PROJECT_ROOT, filesystem: () => fs });

    await expect(output(tool, "a.pdf")).rejects.toMatchObject({
      name: "FilesystemUnsupportedOperationError",
      operation: "readFileBytes",
      consumer: "read_pdf",
    });
    expect(fs.calls).toEqual([]);
  });
});

describe("extract_document through an injected filesystem backend", () => {
  it("hands the engine the exact bytes the backend returns, reading nothing from disk", async () => {
    const fs = new MemoryFilesystem({ "docs/a.docx": DOCX_BYTES });
    const extractText = vi.fn(async (_bytes: Uint8Array) => "  from backend  ");
    const tool = createExtractDocumentTool({
      projectRoot: PROJECT_ROOT,
      filesystem: fs,
      extractText,
    });

    const result = await envelope(tool, "docs/a.docx");

    expect(result).toEqual({
      ok: true,
      path: "docs/a.docx",
      format: "docx",
      chars: 12,
      truncated: false,
      text: "from backend",
    });
    expect(Array.from(extractText.mock.calls[0]?.[0] ?? [])).toEqual(Array.from(DOCX_BYTES));
    expect(diskCalls).toEqual([]);
  });

  it("extracts the fixture's text with the real mammoth engine through the backend", async () => {
    const fs = new MemoryFilesystem({ "hello.docx": DOCX_BYTES });
    const tool = createExtractDocumentTool({ projectRoot: PROJECT_ROOT, filesystem: fs });

    const result = await envelope(tool, "hello.docx");

    expect(result).toMatchObject({ ok: true, text: "Hello loopzero docx\n\nSecond paragraph" });
  });

  it("refuses a document over maxBytes from the backend's stat without reading it", async () => {
    const fs = new MemoryFilesystem({ "big.docx": DOCX_BYTES });
    const tool = createExtractDocumentTool({
      projectRoot: PROJECT_ROOT,
      filesystem: fs,
      maxBytes: 16,
    });

    const result = await envelope(tool, "big.docx");

    expect(result).toEqual({
      ok: false,
      error: "document_too_large",
      path: "big.docx",
      bytes: DOCX_BYTES.byteLength,
      limit_bytes: 16,
    });
    expect(fs.calls).toEqual(["stat:big.docx"]);
  });

  it("refuses an unsupported extension before the backend is reached", async () => {
    const fs = new MemoryFilesystem({ "sheet.xlsx": DOCX_BYTES });
    const tool = createExtractDocumentTool({ projectRoot: PROJECT_ROOT, filesystem: fs });

    expect(await envelope(tool, "sheet.xlsx")).toEqual({
      ok: false,
      error: "unsupported_document_type",
      path: "sheet.xlsx",
      supported: [".docx"],
    });
    expect(fs.calls).toEqual([]);
  });

  it("refuses bytes without the zip signature as not_a_document", async () => {
    const fs = new MemoryFilesystem({ "fake.docx": "plain text" });
    const tool = createExtractDocumentTool({ projectRoot: PROJECT_ROOT, filesystem: fs });

    expect(await envelope(tool, "fake.docx")).toEqual({
      ok: false,
      error: "not_a_document",
      path: "fake.docx",
    });
  });

  it("refuses a secret segment at any depth before the backend is reached", async () => {
    const fs = new MemoryFilesystem();
    const tool = createExtractDocumentTool({ projectRoot: PROJECT_ROOT, filesystem: fs });

    expect(await envelope(tool, "node_modules/pkg/a.docx")).toEqual({
      ok: false,
      error: "path_traversal",
      path: "node_modules/pkg/a.docx",
    });
    expect(fs.calls).toEqual([]);
  });

  it("fails construction with FilesystemUnsupportedOperationError naming readFileBytes", () => {
    let caught: unknown;
    try {
      createExtractDocumentTool({
        projectRoot: PROJECT_ROOT,
        filesystem: new FourMethodFilesystem(),
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(FilesystemUnsupportedOperationError);
    expect((caught as FilesystemUnsupportedOperationError).operation).toBe("readFileBytes");
  });
});
