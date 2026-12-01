import {
  FileNotFoundError,
  type FileStat,
  FilesystemBackend,
  FilesystemSecurityError,
  type WriteFileOptions,
} from "loopzero-sdk/filesystem";

/**
 * An in-memory `FilesystemBackend` implementing every optional operation, for proving that a tool
 * routes ALL of its storage through an injected backend. Files live in a Map keyed by the
 * boundary-relative path; a directory exists when some file sits below it. Every call is recorded
 * in `calls` as `<operation>:<path>` (a rename as `rename:<from>-><to>`).
 *
 * The boundary is enforced like a real backend would: an absolute path or a `..` segment raises
 * `FilesystemSecurityError`, and so does any path listed in `refusedPaths` (standing in for a
 * symlink that escapes on the remote side, which only the backend can see).
 */
export class MemoryFilesystem extends FilesystemBackend {
  readonly calls: string[] = [];
  readonly files: Map<string, Uint8Array>;
  /** Overrides the size `stat` reports for a path, to simulate a file that grows after `stat`. */
  readonly reportedSizes = new Map<string, number>();
  private readonly refusedPaths: Set<string>;

  constructor(
    files: Record<string, string | Uint8Array> = {},
    options: { readOnly?: boolean; refusedPaths?: string[] } = {},
  ) {
    super({ basePath: "/memory", readOnly: options.readOnly ?? false });
    this.files = new Map(
      Object.entries(files).map(([path, content]) => [
        path,
        typeof content === "string" ? new TextEncoder().encode(content) : content.slice(),
      ]),
    );
    this.refusedPaths = new Set(options.refusedPaths ?? []);
  }

  /** A file's content as UTF-8, for assertions. */
  text(path: string): string | undefined {
    const bytes = this.files.get(path);
    return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
  }

  async readFile(path: string): Promise<string> {
    this.calls.push(`readFile:${path}`);
    return new TextDecoder().decode(this.bytesOf(path));
  }

  async readFileBytes(path: string): Promise<Uint8Array> {
    this.calls.push(`readFileBytes:${path}`);
    // A fresh copy, as the contract requires: a PDF engine transfers (detaches) the buffer it gets.
    return this.bytesOf(path).slice();
  }

  async writeFile(path: string, content: string, _opts?: WriteFileOptions): Promise<FileStat> {
    this.calls.push(`writeFile:${path}`);
    this.guard(path);
    this.assertWritable();
    const bytes = new TextEncoder().encode(content);
    this.files.set(path, bytes);
    return { size: bytes.byteLength, mtimeMs: 1, isFile: true, isDirectory: false };
  }

  async stat(path: string): Promise<FileStat> {
    this.calls.push(`stat:${path}`);
    this.guard(path);
    const bytes = this.files.get(path);
    if (bytes !== undefined) {
      const size = this.reportedSizes.get(path) ?? bytes.byteLength;
      return { size, mtimeMs: 1, isFile: true, isDirectory: false };
    }
    if (this.isDirectory(path)) return { size: 0, mtimeMs: 1, isFile: false, isDirectory: true };
    throw new FileNotFoundError(path);
  }

  async list(path: string): Promise<string[]> {
    this.calls.push(`list:${path}`);
    this.guard(path);
    const prefix = path === "." ? "" : `${path}/`;
    const names = new Set<string>();
    for (const key of this.files.keys()) {
      if (key.startsWith(prefix)) names.add(key.slice(prefix.length).split("/")[0] as string);
    }
    return [...names];
  }

  async deleteFile(path: string): Promise<void> {
    this.calls.push(`deleteFile:${path}`);
    this.guard(path);
    this.assertWritable();
    if (!this.files.delete(path)) throw new FileNotFoundError(path);
  }

  async rename(fromPath: string, toPath: string): Promise<void> {
    this.calls.push(`rename:${fromPath}->${toPath}`);
    this.guard(fromPath);
    this.guard(toPath);
    this.assertWritable();
    const bytes = this.files.get(fromPath);
    if (bytes === undefined) throw new FileNotFoundError(fromPath);
    this.files.delete(fromPath);
    this.files.set(toPath, bytes);
  }

  /** The calls that changed storage. */
  mutations(): string[] {
    return this.calls.filter((c) => /^(writeFile|deleteFile|rename):/.test(c));
  }

  private bytesOf(path: string): Uint8Array {
    this.guard(path);
    const bytes = this.files.get(path);
    if (bytes === undefined) throw new FileNotFoundError(path);
    return bytes;
  }

  private isDirectory(path: string): boolean {
    if (path === ".") return true;
    return [...this.files.keys()].some((key) => key.startsWith(`${path}/`));
  }

  private guard(path: string): void {
    if (path.startsWith("/") || path.split("/").includes("..") || this.refusedPaths.has(path)) {
      throw new FilesystemSecurityError(`Path escapes the memory boundary: ${path}`);
    }
  }
}

/** A backend with only the four abstract methods, as every backend was before the optional ones. */
export class FourMethodFilesystem extends FilesystemBackend {
  readonly calls: string[] = [];
  async readFile(path: string): Promise<string> {
    this.calls.push(`readFile:${path}`);
    return "";
  }
  async writeFile(path: string): Promise<FileStat> {
    this.calls.push(`writeFile:${path}`);
    return { size: 0, mtimeMs: 0, isFile: true, isDirectory: false };
  }
  async stat(path: string): Promise<FileStat> {
    this.calls.push(`stat:${path}`);
    return { size: 0, mtimeMs: 0, isFile: true, isDirectory: false };
  }
  async list(path: string): Promise<string[]> {
    this.calls.push(`list:${path}`);
    return [];
  }
}

/** A backend that can delete but not rename. */
export class DeleteOnlyFilesystem extends FourMethodFilesystem {
  async deleteFile(path: string): Promise<void> {
    this.calls.push(`deleteFile:${path}`);
  }
}
