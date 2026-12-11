import { describe, expect, it } from "vitest";

import { pushScope } from "../push-scope.mjs";

/** A unified diff (`git log -p --unified=0` shape) touching the given files. */
function diff(...files: Array<{ path: string; lines: string[]; header?: string }>): string {
  return files
    .map(
      ({ path, lines, header }) =>
        `diff --git a/${path} b/${path}\n${header ?? ""}--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n${lines.join("\n")}\n`,
    )
    .join("");
}

const VERSION_BUMP = ['-  "version": "0.4.4",', '+  "version": "0.4.5",'];

describe("pushScope", () => {
  it("calls a version bump plus a changelog entry a release", () => {
    const patch = diff(
      { path: "packages/sdk/package.json", lines: VERSION_BUMP },
      { path: "packages/sdk/CHANGELOG.md", lines: ["+## 0.4.5", "+- A fix."] },
    );

    expect(pushScope(patch)).toBe("release");
  });

  it("calls a changeset alone a release", () => {
    const patch = diff({ path: ".changeset/brave-fix.md", lines: ["+Fix."] });

    expect(pushScope(patch)).toBe("release");
  });

  it("calls a dependency change in package.json code", () => {
    const patch = diff({
      path: "packages/sdk/package.json",
      lines: [...VERSION_BUMP, '-    "zod": "4.6.6",', '+    "zod": "4.6.7",'],
    });

    expect(pushScope(patch)).toBe("code");
  });

  it("calls any source change code", () => {
    const patch = diff(
      { path: "packages/sdk/CHANGELOG.md", lines: ["+- A fix."] },
      { path: "packages/sdk/src/index.ts", lines: ["+export {};"] },
    );

    expect(pushScope(patch)).toBe("code");
  });

  it("calls a README change code, because tests read READMEs", () => {
    const patch = diff({ path: "README.md", lines: ["+More."] });

    expect(pushScope(patch)).toBe("code");
  });

  it("calls a deleted changelog code, because a test checks that it exists", () => {
    const patch = diff({
      path: "packages/sdk/CHANGELOG.md",
      header: "deleted file mode 100644\n",
      lines: ["-# Changelog"],
    });

    expect(pushScope(patch)).toBe("code");
  });

  it("calls an empty diff code, so a push it cannot read is validated in full", () => {
    expect(pushScope("")).toBe("code");
  });
});
