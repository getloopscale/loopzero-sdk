import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileNotFoundError, type FileStat, FilesystemBackend } from "loopzero-sdk/filesystem";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createEditFileTool } from "../src/edit-file.js";
import { textHandler } from "./text-handler.js";

/** In-memory backend that records every write, so a test can see whether a `.bak` was written. */
class RecordingFs extends FilesystemBackend {
  writes: Array<{ path: string; content: string }> = [];
  constructor(private readonly files: Map<string, string>) {
    super();
  }
  async readFile(path: string): Promise<string> {
    const content = this.files.get(path);
    if (content === undefined) throw new FileNotFoundError(path);
    return content;
  }
  async writeFile(path: string, content: string): Promise<FileStat> {
    this.writes.push({ path, content });
    this.files.set(path, content);
    return { size: content.length, mtimeMs: 0, isFile: true, isDirectory: false };
  }
  async stat(): Promise<FileStat> {
    return { size: 0, mtimeMs: 0, isFile: true, isDirectory: false };
  }
  async list(): Promise<string[]> {
    return [];
  }
}

let projectRoot: string;

beforeEach(() => {
  projectRoot = mkdtempSync(join(tmpdir(), "sdk-editfile-backup-"));
});

afterEach(() => {
  rmSync(projectRoot, { recursive: true, force: true });
});

describe("createEditFileTool backup option, local filesystem", () => {
  it("writes no .bak when the caller passes backup: false (exact match)", async () => {
    writeFileSync(join(projectRoot, "a.ts"), "const x = 1;\n");
    const tool = createEditFileTool({ projectRoot, backup: false });

    const parsed = JSON.parse(
      await textHandler(tool)({ path: "a.ts", old_string: "x = 1", new_string: "x = 2" }),
    );

    expect(parsed).toEqual({ ok: true, replacements: 1 });
    expect(readFileSync(join(projectRoot, "a.ts"), "utf-8")).toBe("const x = 2;\n");
    expect(readdirSync(projectRoot)).toEqual(["a.ts"]);
  });

  it("writes no .bak when the caller passes backup: false (whitespace-normalized match)", async () => {
    writeFileSync(join(projectRoot, "b.ts"), "if (a)   {\n  run();\n}\n");
    const tool = createEditFileTool({ projectRoot, backup: false });

    const parsed = JSON.parse(
      await textHandler(tool)({
        path: "b.ts",
        old_string: "if (a) { run(); }",
        new_string: "if (b) { run(); }",
      }),
    );

    expect(parsed).toEqual({ ok: true, replacements: 1 });
    expect(readdirSync(projectRoot)).toEqual(["b.ts"]);
  });

  it("leaves a planted .bak symlink untouched when backup is off", async () => {
    const outside = mkdtempSync(join(tmpdir(), "sdk-editfile-backup-outside-"));
    try {
      const target = join(outside, "victim.txt");
      writeFileSync(target, "untouched");
      writeFileSync(join(projectRoot, "c.ts"), "let y = 1;\n");
      symlinkSync(target, join(projectRoot, "c.ts.bak"));
      const tool = createEditFileTool({ projectRoot, backup: false });

      const parsed = JSON.parse(
        await textHandler(tool)({ path: "c.ts", old_string: "y = 1", new_string: "y = 2" }),
      );

      expect(parsed).toEqual({ ok: true, replacements: 1 });
      expect(readFileSync(target, "utf-8")).toBe("untouched");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("still writes the .bak by default", async () => {
    writeFileSync(join(projectRoot, "d.ts"), "const z = 1;\n");
    const tool = createEditFileTool({ projectRoot });

    await textHandler(tool)({ path: "d.ts", old_string: "z = 1", new_string: "z = 2" });

    expect(existsSync(join(projectRoot, "d.ts.bak"))).toBe(true);
    expect(readFileSync(join(projectRoot, "d.ts.bak"), "utf-8")).toBe("const z = 1;\n");
  });

  it("tells the model about the backup only when one is written", () => {
    expect(createEditFileTool({ projectRoot }).description).toContain(".bak");
    expect(createEditFileTool({ projectRoot, backup: false }).description).not.toContain(".bak");
  });
});

describe("createEditFileTool backup option, injected filesystem", () => {
  it("writes only the edited file when the caller passes backup: false", async () => {
    const fs = new RecordingFs(new Map([["src/a.ts", "const x = 1;\n"]]));
    const tool = createEditFileTool({ projectRoot: "/nope", filesystem: fs, backup: false });

    const parsed = JSON.parse(
      await textHandler(tool)({ path: "src/a.ts", old_string: "x = 1", new_string: "x = 2" }),
    );

    expect(parsed).toEqual({ ok: true, replacements: 1 });
    expect(fs.writes).toEqual([{ path: "src/a.ts", content: "const x = 2;\n" }]);
  });

  it("still writes the .bak first by default", async () => {
    const fs = new RecordingFs(new Map([["src/a.ts", "const x = 1;\n"]]));
    const tool = createEditFileTool({ projectRoot: "/nope", filesystem: fs });

    await textHandler(tool)({ path: "src/a.ts", old_string: "x = 1", new_string: "x = 2" });

    expect(fs.writes.map((w) => w.path)).toEqual(["src/a.ts.bak", "src/a.ts"]);
  });
});
