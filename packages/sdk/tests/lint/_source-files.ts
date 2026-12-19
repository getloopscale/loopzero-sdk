import { readdir } from "node:fs/promises";
import { join } from "node:path";

/**
 * Every file under `root` whose base name `keep` accepts, as absolute paths in sorted order.
 *
 * One recursive directory read, shared by the lint tests that each walked the tree their own way,
 * with a `readdir` and a `stat` per entry. The entries carry their own type, so no file is stat'ed;
 * there are no symbolic links under `src/` or `tests/` for the old `stat` to have followed, and the
 * lists this returns matched the old walks file for file on 2026-12-19.
 *
 * Measured that day: `no-process-chdir.test.ts`, which takes 0.4 s alone, passed its 20 s limit in
 * the pre-push hook while another suite loaded the machine. Under a simulated CPU and disk load this
 * shape scanned in 0.5 to 1.1 s against 0.6 to 1.5 s for the old walk, so it trims the cost and does
 * not by itself explain the 20 s.
 */
export async function listSourceFiles(
  root: string,
  keep: (name: string) => boolean,
): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && keep(entry.name))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

/** A TypeScript source, declaration files included. */
export const isTs = (name: string): boolean => name.endsWith(".ts");

/** A TypeScript source that is not a declaration file. */
export const isTsSource = (name: string): boolean => isTs(name) && !name.endsWith(".d.ts");

/** A test file. */
export const isTestFile = (name: string): boolean => name.endsWith(".test.ts");
