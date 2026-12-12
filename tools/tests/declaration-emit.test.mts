import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const EMIT = resolve(dirname(fileURLToPath(import.meta.url)), "../declaration-emit/emit.mjs");

type Exports = Record<string, { import: { types: string }; require: { types: string } }>;

function entry(name: string): Exports[string] {
  return { import: { types: `./dist/${name}.d.ts` }, require: { types: `./dist/${name}.d.cts` } };
}

/** A throwaway package: its manifest, a standalone tsconfig and the given sources. */
function fixture(opts: { outDir: string; exports: Exports; sources: Record<string, string> }) {
  const dir = mkdtempSync(join(tmpdir(), "declaration-emit-"));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "fixture", type: "module", exports: opts.exports }),
  );
  writeFileSync(
    join(dir, "tsconfig.build.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "Preserve",
        moduleResolution: "Bundler",
        strict: true,
        types: [],
        rootDir: "src",
        outDir: opts.outDir,
        declaration: true,
        emitDeclarationOnly: true,
        stripInternal: true,
      },
      include: ["src/**/*"],
    }),
  );
  for (const [file, text] of Object.entries(opts.sources)) {
    mkdirSync(dirname(join(dir, "src", file)), { recursive: true });
    writeFileSync(join(dir, "src", file), text);
  }
  return dir;
}

function emit(dir: string, args: string[] = []) {
  return spawnSync(process.execPath, [EMIT, ...args], { cwd: dir, encoding: "utf8" });
}

describe("declaration-emit", () => {
  it("test_every_require_types_entry_gets_a_copy_of_its_import_types_declaration", () => {
    const dir = fixture({
      outDir: "dist",
      exports: { ".": entry("index"), "./extra": entry("extra") },
      sources: {
        "index.ts": "export const answer: number = 42;\n",
        "extra.ts": "export interface Extra { readonly id: string }\n",
      },
    });

    const result = emit(dir);

    expect(result.status, result.stderr).toBe(0);
    for (const name of ["index", "extra"]) {
      expect(readFileSync(join(dir, "dist", `${name}.d.cts`), "utf8")).toBe(
        readFileSync(join(dir, "dist", `${name}.d.ts`), "utf8"),
      );
    }
    expect(readFileSync(join(dir, "dist", "index.d.ts"), "utf8")).toContain(
      "export declare const answer: number;",
    );
  });

  it("test_an_entry_named_apart_from_its_file_gets_an_entry_file_that_re_exports_it", () => {
    const dir = fixture({
      outDir: "dist/types",
      exports: { "./tool": entry("tool") },
      sources: {
        "tool.ts": "export const wide = 1;\nexport const narrow = 2;\nexport default narrow;\n",
        "tool-entry.ts": 'export { narrow, default } from "./tool.js";\n',
      },
    });

    const result = emit(dir, ["--entry", "tool=src/tool-entry.ts"]);

    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(dir, "dist", "tool.d.ts"), "utf8")).toBe(
      'export * from "./types/tool-entry.js";\nexport { default } from "./types/tool-entry.js";\n',
    );
    expect(existsSync(join(dir, "dist", "tool.d.cts"))).toBe(true);
  });

  it("test_an_entry_file_that_would_overwrite_an_emitted_declaration_fails_the_build", () => {
    const dir = fixture({
      outDir: "dist",
      exports: { "./tool": entry("tool") },
      sources: {
        "tool.ts": "export const wide = 1;\n",
        "tool-entry.ts": 'export { wide } from "./tool.js";\n',
      },
    });

    const result = emit(dir, ["--entry", "tool=src/tool-entry.ts"]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("dist/tool.d.ts is an emitted declaration");
  });

  it("test_a_declared_entry_that_tsc_did_not_emit_fails_and_names_the_entry", () => {
    const dir = fixture({
      outDir: "dist",
      exports: { ".": entry("index"), "./missing": entry("missing") },
      sources: { "index.ts": "export const a = 1;\n" },
    });

    const result = emit(dir);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("./missing: ./dist/missing.d.ts was not emitted");
  });

  it("test_a_type_error_fails_the_build_with_the_compiler_status", () => {
    const dir = fixture({
      outDir: "dist",
      exports: { ".": entry("index") },
      sources: { "index.ts": "export const a: number = 'not a number';\n" },
    });

    const result = emit(dir);

    expect(result.status).not.toBe(0);
    expect(result.stdout).toContain("TS2322");
  });
});
