/**
 * Conformance: the injected FilesystemProvider path (backed by the real `LocalFilesystem`) must produce
 * output IDENTICAL to the local `fs` path for glob_files / search_text / edit_file / apply_patch /
 * view_image / read_pdf / extract_document. This is the
 * end-to-end backward-compatibility proof — same fixture on disk, both code paths, byte-identical result.
 */
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalFilesystem } from "loopzero-sdk/filesystem";
import { afterEach, describe, expect, it } from "vitest";

import { createApplyPatchTool } from "../src/apply-patch.js";
import { createEditFileTool } from "../src/edit-file.js";
import { createExtractDocumentTool } from "../src/extract-document.js";
import { createGlobTool } from "../src/glob-files.js";
import { createReadPdfTool } from "../src/read-pdf.js";
import { createSearchTextTool } from "../src/search-text.js";
import { createViewImageTool } from "../src/view-image.js";
import { textHandler } from "./text-handler.js";

const roots: string[] = [];
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "fs-conformance-"));
  roots.push(root);
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "src", "sub"), { recursive: true });
  writeFileSync(join(root, "README.md"), "# title\nNEEDLE at top\n");
  writeFileSync(join(root, "src", "a.ts"), "const x = 1;\nconst NEEDLE = 2;\n");
  writeFileSync(join(root, "src", "sub", "c.ts"), "export const c = 3;\n");
  return root;
}

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

describe("fs-injection conformance — local path === injected LocalFilesystem path", () => {
  it("glob_files: identical output with and without injection", async () => {
    const root = fixture();
    const local = createGlobTool({ projectRoot: root });
    const injected = createGlobTool({
      projectRoot: root,
      filesystem: new LocalFilesystem({ basePath: root }),
    });
    const args = { pattern: "**/*.ts" };
    expect(await textHandler(injected)(args)).toBe(await textHandler(local)(args));
  });

  it("search_text: identical output with and without injection", async () => {
    const root = fixture();
    const local = createSearchTextTool({ projectRoot: root });
    const injected = createSearchTextTool({
      projectRoot: root,
      filesystem: new LocalFilesystem({ basePath: root }),
    });
    const args = { query: "NEEDLE" };
    expect(await textHandler(injected)(args)).toBe(await textHandler(local)(args));
  });

  it("edit_file: identical result JSON and identical on-disk content", async () => {
    const rootLocal = fixture();
    const rootInj = fixture();
    const local = createEditFileTool({ projectRoot: rootLocal });
    const injected = createEditFileTool({
      projectRoot: rootInj,
      filesystem: new LocalFilesystem({ basePath: rootInj }),
    });
    const args = {
      path: "src/a.ts",
      old_string: "const NEEDLE = 2;",
      new_string: "const NEEDLE = 42;",
    };
    const resLocal = await textHandler(local)(args);
    const resInj = await textHandler(injected)(args);
    expect(resInj).toBe(resLocal);
    expect(readFileSync(join(rootInj, "src", "a.ts"), "utf-8")).toBe(
      readFileSync(join(rootLocal, "src", "a.ts"), "utf-8"),
    );
    // Both paths leave a .bak with the pre-edit content.
    expect(readFileSync(join(rootInj, "src", "a.ts.bak"), "utf-8")).toBe(
      readFileSync(join(rootLocal, "src", "a.ts.bak"), "utf-8"),
    );
  });
});

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** Every file under `root`, path → content, for comparing two trees. */
function snapshot(root: string, dir = ""): Record<string, string> {
  const out: Record<string, string> = {};
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    const rel = dir === "" ? entry.name : `${dir}/${entry.name}`;
    if (entry.isDirectory()) Object.assign(out, snapshot(root, rel));
    else out[rel] = readFileSync(join(root, rel), "utf-8");
  }
  return out;
}

describe("fs-injection conformance for the tools that need optional backend operations", () => {
  it("apply_patch: identical result JSON and identical tree after add, update, delete and move", async () => {
    const rootLocal = fixture();
    const rootInj = fixture();
    const patch = [
      "*** Begin Patch",
      "*** Add File: src/new.ts",
      "+export const added = 1;",
      "*** Update File: src/a.ts",
      "@@",
      "-const NEEDLE = 2;",
      "+const NEEDLE = 3;",
      "*** Delete File: README.md",
      "*** Update File: src/sub/c.ts",
      "*** Move to: lib/c.ts",
      "@@",
      "-export const c = 3;",
      "+export const c = 4;",
      "*** End Patch",
    ].join("\n");
    const local = createApplyPatchTool({ projectRoot: rootLocal });
    const injected = createApplyPatchTool({
      projectRoot: rootInj,
      filesystem: new LocalFilesystem({ basePath: rootInj }),
    });

    const resLocal = await textHandler(local)({ patch });
    const resInj = await textHandler(injected)({ patch });

    expect(resInj).toBe(resLocal);
    expect(JSON.parse(resInj).ok).toBe(true);
    expect(snapshot(rootInj)).toEqual(snapshot(rootLocal));
  });

  it("view_image: identical model output with and without injection", async () => {
    const root = fixture();
    writeFileSync(join(root, "shot.png"), PNG_1PX);
    const local = createViewImageTool({ projectRoot: root });
    const injected = createViewImageTool({
      projectRoot: root,
      filesystem: new LocalFilesystem({ basePath: root }),
    });

    for (const path of ["shot.png", "missing.png", "README.md", "../x.png"]) {
      expect(await injected.handler({ path }, {} as never)).toEqual(
        await local.handler({ path }, {} as never),
      );
    }
  });

  it("read_pdf: identical envelope with and without injection", async () => {
    const root = fixture();
    copyFileSync(join(FIXTURES, "hello.pdf"), join(root, "hello.pdf"));
    const local = createReadPdfTool({ projectRoot: root });
    const injected = createReadPdfTool({
      projectRoot: root,
      filesystem: new LocalFilesystem({ basePath: root }),
    });

    for (const path of ["hello.pdf", "missing.pdf", "README.md", "src"]) {
      expect(await injected.handler({ path }, {} as never)).toBe(
        await local.handler({ path }, {} as never),
      );
    }
  });

  it("extract_document: identical envelope with and without injection", async () => {
    const root = fixture();
    copyFileSync(join(FIXTURES, "hello.docx"), join(root, "hello.docx"));
    writeFileSync(join(root, "fake.docx"), "not a zip");
    const local = createExtractDocumentTool({ projectRoot: root });
    const injected = createExtractDocumentTool({
      projectRoot: root,
      filesystem: new LocalFilesystem({ basePath: root }),
    });

    for (const path of ["hello.docx", "missing.docx", "fake.docx", "README.md"]) {
      expect(await injected.handler({ path }, {} as never)).toBe(
        await local.handler({ path }, {} as never),
      );
    }
  });
});
