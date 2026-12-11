import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const root = mkdtempSync(join(tmpdir(), "turbo-inputs-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function put(rel: string, body: string): void {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), body);
}

function pkg(name: string): string {
  return JSON.stringify({ name, version: "0.0.0", scripts: { test: "true", build: "true" } });
}

function git(...args: string[]): void {
  execFileSync("git", args, { cwd: root, stdio: "ignore" });
}

function hashes(): Record<string, string> {
  const turbo = join(REPO, "node_modules", ".bin", "turbo");
  const out = execFileSync(turbo, ["run", "test", "--dry=json"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1" },
  });
  const tasks = (JSON.parse(out) as { tasks: { taskId: string; hash: string }[] }).tasks;
  return Object.fromEntries(tasks.map((t) => [t.taskId, t.hash]));
}

function changed(rel: string, body: string): string[] {
  const before = hashes();
  put(rel, body);
  git("add", "-A");
  const after = hashes();
  return Object.keys(after).filter((k) => after[k] !== before[k]);
}

describe("turbo test task inputs", () => {
  beforeAll(() => {
    cpSync(join(REPO, "turbo.json"), join(root, "turbo.json"));
    put("package.json", JSON.stringify({ name: "root", private: true, packageManager: "pnpm@9.0.0" }));
    put("pnpm-workspace.yaml", "packages:\n  - packages/*\n");
    put("pnpm-lock.yaml", "lockfileVersion: '9.0'\nimporters: {}\n");
    put(".gitignore", "node_modules\n");
    for (const [dir, name] of [
      ["sdk", "loopzero-sdk"],
      ["sdk-memory", "loopzero-sdk-memory"],
      ["cli", "loopzero-cli"],
    ] as const) {
      put(`packages/${dir}/package.json`, pkg(name));
      put(`packages/${dir}/src/index.ts`, "export {};\n");
    }
    put("packages/cli/templates/a.txt", "a\n");
    put("README.md", "x\n");
    git("init", "-q");
    git("add", "-A");
  });

  it("invalidate tests that read files outside their package", () => {
    expect(changed("packages/sdk-memory/package.json", `${pkg("loopzero-sdk-memory")}\n`)).toContain(
      "loopzero-sdk#test",
    );
    expect(changed("README.md", "y\n")).toContain("loopzero-sdk#test");
    expect(changed("packages/cli/templates/a.txt", "b\n")).toContain("loopzero-cli#test");
    expect(changed("packages/sdk/package.json", `${pkg("loopzero-sdk")}\n`)).toContain(
      "loopzero-cli#test",
    );
  }, 120_000);

  it("leave the SDK suite cached when only a changelog or a changeset changes", () => {
    // The SDK suite takes about 19 minutes. With `$TURBO_ROOT$/**` as its whole input, the release
    // commit of loopzero-sdk 0.4.5 (CHANGELOG plus version) ran it in full on 2026-12-11. No test
    // reads a changelog's text: `sdk-2-0-npm-publish-readiness` only checks that the file exists.
    put("packages/sdk/CHANGELOG.md", "# Changelog\n");
    put(".changeset/config.json", "{}\n");
    git("add", "-A");

    expect(changed("packages/sdk/CHANGELOG.md", "# Changelog\n\n## 0.0.1\n")).not.toContain(
      "loopzero-sdk#test",
    );
    const changeset = "---\n'loopzero-sdk': patch\n---\nFix.\n";
    expect(changed(".changeset/brave-fix.md", changeset)).not.toContain("loopzero-sdk#test");
  }, 120_000);

  it("leave the SDK suite cached across a commit that changes no file", () => {
    // `$TURBO_ROOT$/**` alone also hashed `.git/` (index, objects), so every commit invalidated the
    // suite even when no file a test reads had changed.
    const before = hashes();
    git(
      ...["-c", "user.name=test", "-c", "user.email=test@example.invalid"],
      ...["commit", "-q", "--allow-empty", "-m", "empty"],
    );
    git("add", "-A");

    expect(hashes()["loopzero-sdk#test"]).toBe(before["loopzero-sdk#test"]);
  }, 120_000);
});
