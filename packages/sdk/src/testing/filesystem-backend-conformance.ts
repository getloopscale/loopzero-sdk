import { deepStrictEqual } from "node:assert/strict";
import { type FilesystemBackend, supportsFilesystemOperation } from "../filesystem/types.js";

/** One named check of the {@link FilesystemBackend} contract. */
export interface FilesystemBackendConformanceCase {
  /** Stable name, e.g. `"a written file reads back as written"`. */
  readonly name: string;
  /** Resolves when the backend obeys the rule; throws an `Error` describing the violation. */
  run(): Promise<void>;
  /** Set when the case does not apply to this backend; the reason names why. Running it is a no-op. */
  readonly skipReason?: string;
}

/** How the suite obtains backends to check. */
export interface FilesystemBackendFactory {
  /**
   * A new, empty root for one case: a directory, a key prefix, a container path. Cases never share
   * one, so they never see each other's files.
   */
  freshRoot(): Promise<string>;
  /** A backend whose boundary is `root`. Two backends opened on one root see the same files. */
  open(root: string, options: { readonly readOnly: boolean }): Promise<FilesystemBackend>;
  /** Called with each backend when its case ends, to close connections. */
  dispose?(backend: FilesystemBackend): Promise<void>;
}

function fail(rule: string, detail: string): never {
  throw new Error(`FilesystemBackend rule violated: ${rule}\n${detail}`);
}

function expectEqual(actual: unknown, expected: unknown, rule: string): void {
  try {
    deepStrictEqual(actual, expected);
  } catch (cause) {
    fail(rule, cause instanceof Error ? cause.message : String(cause));
  }
}

/**
 * Resolves when `action` rejects with an error named `errorName`. The name, not `instanceof`,
 * because a backend package can load its own copy of the SDK's error classes.
 */
async function expectRejects(
  action: () => Promise<unknown>,
  errorName: string,
  rule: string,
): Promise<void> {
  try {
    await action();
  } catch (error) {
    const name = error instanceof Error ? error.name : typeof error;
    if (name !== errorName) fail(rule, `expected ${errorName}, got ${name}: ${String(error)}`);
    return;
  }
  fail(rule, `expected ${errorName}, the call resolved`);
}

async function withRoot(
  factory: FilesystemBackendFactory,
  body: (
    fs: FilesystemBackend,
    open: (options: { readonly readOnly: boolean }) => Promise<FilesystemBackend>,
  ) => Promise<void>,
): Promise<void> {
  const root = await factory.freshRoot();
  const opened: FilesystemBackend[] = [];
  const open = async (options: { readonly readOnly: boolean }): Promise<FilesystemBackend> => {
    const backend = await factory.open(root, options);
    opened.push(backend);
    return backend;
  };
  try {
    await body(await open({ readOnly: false }), open);
  } finally {
    for (const backend of opened) await factory.dispose?.(backend);
  }
}

const TEXT = "first line\nsegunda linha, com acentuação\n";
const BYTES = new TextEncoder().encode(TEXT).length;

function coreCases(factory: FilesystemBackendFactory): FilesystemBackendConformanceCase[] {
  return [
    {
      name: "a written file reads back as written, UTF-8 included",
      run: () =>
        withRoot(factory, async (fs) => {
          const stat = await fs.writeFile("notes.txt", TEXT);
          expectEqual(
            await fs.readFile("notes.txt"),
            TEXT,
            "readFile MUST return what writeFile wrote",
          );
          expectEqual(
            { size: stat.size, isFile: stat.isFile, isDirectory: stat.isDirectory },
            { size: BYTES, isFile: true, isDirectory: false },
            "writeFile MUST return the new file's stat, with its size in bytes",
          );
        }),
    },
    {
      name: "a second backend on the same root reads what the first wrote",
      run: () =>
        withRoot(factory, async (fs, open) => {
          await fs.writeFile("shared.txt", "hello");
          const other = await open({ readOnly: false });
          expectEqual(
            await other.readFile("shared.txt"),
            "hello",
            "files MUST outlive the backend instance",
          );
        }),
    },
    {
      name: "a write replaces the file",
      run: () =>
        withRoot(factory, async (fs) => {
          await fs.writeFile("draft.txt", "a longer first version");
          await fs.writeFile("draft.txt", "short");
          expectEqual(
            await fs.readFile("draft.txt"),
            "short",
            "writeFile MUST replace the whole file",
          );
          expectEqual((await fs.stat("draft.txt")).size, 5, "stat MUST report the new size");
        }),
    },
    {
      name: "a write creates the parent directories",
      run: () =>
        withRoot(factory, async (fs) => {
          await fs.writeFile("a/b/c.txt", "deep");
          expectEqual(
            await fs.readFile("a/b/c.txt"),
            "deep",
            "writeFile MUST create missing parents",
          );
          expectEqual(
            (await fs.stat("a/b")).isDirectory,
            true,
            "a parent MUST stat as a directory",
          );
        }),
    },
    {
      name: "a write over a directory is FilesystemError and changes nothing",
      run: () =>
        withRoot(factory, async (fs) => {
          await fs.writeFile("notes/today.md", "hello");
          await expectRejects(
            () => fs.writeFile("notes", "over a directory"),
            "FilesystemError",
            "writeFile MUST refuse a path that is a directory, as a local disk does (EISDIR)",
          );
          expectEqual(
            (await fs.stat("notes")).isDirectory,
            true,
            "a refused write MUST leave the directory a directory",
          );
          expectEqual(
            await fs.readFile("notes/today.md"),
            "hello",
            "a refused write MUST leave the files under the directory as they were",
          );
        }),
    },
    {
      name: "a write under a file is FilesystemError and changes nothing",
      run: () =>
        withRoot(factory, async (fs) => {
          await fs.writeFile("notes", "a file");
          await expectRejects(
            () => fs.writeFile("notes/today.md", "under a file"),
            "FilesystemError",
            "writeFile MUST refuse a path whose parent is a file, as a local disk does (ENOTDIR)",
          );
          expectEqual(
            await fs.readFile("notes"),
            "a file",
            "a refused write MUST leave the file as it was",
          );
          await expectRejects(
            () => fs.list("notes"),
            "FilesystemError",
            "a refused write MUST create nothing under the file, so it still lists as a file",
          );
        }),
    },
    {
      name: "list names the direct entries of a directory",
      run: () =>
        withRoot(factory, async (fs) => {
          await fs.writeFile("docs/readme.txt", "r");
          await fs.writeFile("docs/guide/intro.txt", "i");
          await fs.writeFile("docs/guide/setup.txt", "s");
          await fs.writeFile("top.txt", "t");
          expectEqual(
            (await fs.list("docs")).sort(),
            ["guide", "readme.txt"],
            "list MUST name each direct entry once, files and directories, without recursing",
          );
          expectEqual(
            (await fs.list(".")).sort(),
            ["docs", "top.txt"],
            'list(".") MUST name the entries at the root',
          );
        }),
    },
    {
      name: "a missing file is FileNotFoundError on read, stat and list",
      run: () =>
        withRoot(factory, async (fs) => {
          const rule = "a path that does not exist MUST raise FileNotFoundError";
          await expectRejects(
            () => fs.readFile("absent.txt"),
            "FileNotFoundError",
            `${rule} (readFile)`,
          );
          await expectRejects(() => fs.stat("absent.txt"), "FileNotFoundError", `${rule} (stat)`);
          await expectRejects(() => fs.list("absent-dir"), "FileNotFoundError", `${rule} (list)`);
        }),
    },
    {
      name: "exists tells a written file from a missing one",
      run: () =>
        withRoot(factory, async (fs) => {
          await fs.writeFile("here.txt", "x");
          expectEqual(
            [await fs.exists("here.txt"), await fs.exists("gone.txt")],
            [true, false],
            "exists MUST be true for a written file and false for a missing one",
          );
        }),
    },
    {
      name: "a write with the current mtime succeeds",
      run: () =>
        withRoot(factory, async (fs) => {
          const first = await fs.writeFile("guarded.txt", "v1");
          await fs.writeFile("guarded.txt", "v2", { expectedMtime: first.mtimeMs });
          expectEqual(
            await fs.readFile("guarded.txt"),
            "v2",
            "a write whose expectedMtime matches MUST apply",
          );
        }),
    },
    {
      name: "a write with a stale mtime is StaleFileError and changes nothing",
      run: () =>
        withRoot(factory, async (fs) => {
          const first = await fs.writeFile("guarded.txt", "v1");
          await expectRejects(
            () => fs.writeFile("guarded.txt", "v2", { expectedMtime: first.mtimeMs - 60_000 }),
            "StaleFileError",
            "a write whose expectedMtime differs from the file's MUST raise StaleFileError",
          );
          expectEqual(
            await fs.readFile("guarded.txt"),
            "v1",
            "a stale write MUST NOT change the file",
          );
        }),
    },
    {
      name: "a path outside the root is FilesystemSecurityError",
      run: () =>
        withRoot(factory, async (fs) => {
          const rule = "a path that leaves the root MUST raise FilesystemSecurityError";
          await expectRejects(
            () => fs.readFile("../outside.txt"),
            "FilesystemSecurityError",
            `${rule} (readFile)`,
          );
          await expectRejects(
            () => fs.writeFile("a/../../outside.txt", "x"),
            "FilesystemSecurityError",
            `${rule} (writeFile)`,
          );
          await expectRejects(() => fs.stat("../"), "FilesystemSecurityError", `${rule} (stat)`);
          await expectRejects(() => fs.list(".."), "FilesystemSecurityError", `${rule} (list)`);
        }),
    },
    {
      name: "a read-only backend reads and refuses every write",
      run: () =>
        withRoot(factory, async (fs, open) => {
          await fs.writeFile("fixed.txt", "kept");
          const readOnly = await open({ readOnly: true });
          expectEqual(
            await readOnly.readFile("fixed.txt"),
            "kept",
            "a read-only backend MUST read",
          );
          await expectRejects(
            () => readOnly.writeFile("fixed.txt", "changed"),
            "FilesystemReadOnlyError",
            "a read-only backend MUST raise FilesystemReadOnlyError on writeFile",
          );
          expectEqual(
            await fs.readFile("fixed.txt"),
            "kept",
            "a refused write MUST change nothing",
          );
        }),
    },
  ];
}

function optionalCases(factory: FilesystemBackendFactory): FilesystemBackendConformanceCase[] {
  const whenSupported = (
    operation: "deleteFile" | "rename" | "readFileBytes",
    name: string,
    body: (
      fs: FilesystemBackend,
      open: (o: { readonly readOnly: boolean }) => Promise<FilesystemBackend>,
    ) => Promise<void>,
  ): FilesystemBackendConformanceCase => ({
    name,
    run: () =>
      withRoot(factory, async (fs, open) => {
        if (!supportsFilesystemOperation(fs, operation)) return;
        await body(fs, open);
      }),
  });
  return [
    whenSupported(
      "deleteFile",
      "deleteFile removes a file, and a missing one is FileNotFoundError",
      async (fs) => {
        if (!supportsFilesystemOperation(fs, "deleteFile")) return;
        await fs.writeFile("old.txt", "x");
        await fs.deleteFile("old.txt");
        expectEqual(await fs.exists("old.txt"), false, "deleteFile MUST remove the file");
        await expectRejects(
          () => fs.deleteFile("old.txt"),
          "FileNotFoundError",
          "deleteFile on a missing file MUST raise FileNotFoundError",
        );
      },
    ),
    whenSupported(
      "deleteFile",
      "deleteFile on a read-only backend is FilesystemReadOnlyError",
      async (fs, open) => {
        await fs.writeFile("kept.txt", "x");
        const readOnly = await open({ readOnly: true });
        if (!supportsFilesystemOperation(readOnly, "deleteFile")) return;
        await expectRejects(
          () => readOnly.deleteFile("kept.txt"),
          "FilesystemReadOnlyError",
          "deleteFile on a read-only backend MUST raise FilesystemReadOnlyError",
        );
      },
    ),
    whenSupported(
      "rename",
      "rename moves a file over another and creates the parents",
      async (fs) => {
        if (!supportsFilesystemOperation(fs, "rename")) return;
        await fs.writeFile("from.txt", "moved");
        await fs.writeFile("to/dest.txt", "replaced");
        await fs.rename("from.txt", "to/dest.txt");
        expectEqual(
          [await fs.exists("from.txt"), await fs.readFile("to/dest.txt")],
          [false, "moved"],
          "rename MUST move the source and replace a file at the destination",
        );
        await fs.rename("to/dest.txt", "new/dir/final.txt");
        expectEqual(
          await fs.readFile("new/dir/final.txt"),
          "moved",
          "rename MUST create missing parents",
        );
        await expectRejects(
          () => fs.rename("from.txt", "x.txt"),
          "FileNotFoundError",
          "rename of a missing source MUST raise FileNotFoundError",
        );
      },
    ),
    whenSupported(
      "rename",
      "rename onto a directory is FilesystemError and keeps the source",
      async (fs) => {
        if (!supportsFilesystemOperation(fs, "rename")) return;
        await fs.writeFile("source.txt", "kept");
        await fs.writeFile("target/inside.txt", "inside");
        await expectRejects(
          () => fs.rename("source.txt", "target"),
          "FilesystemError",
          "rename MUST refuse a destination that is a directory, as a local disk does",
        );
        expectEqual(
          [await fs.readFile("source.txt"), await fs.readFile("target/inside.txt")],
          ["kept", "inside"],
          "a refused rename MUST leave the source and the directory as they were",
        );
      },
    ),
    whenSupported(
      "readFileBytes",
      "readFileBytes returns the file's bytes in a fresh array",
      async (fs) => {
        if (!supportsFilesystemOperation(fs, "readFileBytes")) return;
        await fs.writeFile("text.txt", TEXT);
        const first = await fs.readFileBytes("text.txt");
        expectEqual(
          Array.from(first),
          Array.from(new TextEncoder().encode(TEXT)),
          "readFileBytes MUST return the UTF-8 bytes of the file",
        );
        first.fill(0);
        expectEqual(
          new TextDecoder().decode(await fs.readFileBytes("text.txt")),
          TEXT,
          "readFileBytes MUST return a fresh array the caller may change",
        );
        await expectRejects(
          () => fs.readFileBytes("absent.bin"),
          "FileNotFoundError",
          "readFileBytes of a missing file MUST raise FileNotFoundError",
        );
      },
    ),
  ];
}

/**
 * The cases every {@link FilesystemBackend} passes, runner-free: wrap each in the runner's `it`.
 * The optional operations are checked only on a backend that implements them.
 *
 * ```ts
 * for (const c of filesystemBackendConformanceCases(factory)) it(c.name, c.run);
 * ```
 */
export function filesystemBackendConformanceCases(
  factory: FilesystemBackendFactory,
): readonly FilesystemBackendConformanceCase[] {
  return [...coreCases(factory), ...optionalCases(factory)];
}
