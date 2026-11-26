/**
 * Integration test for @getloopscale/loopzero-codemod-sdk-2-0.
 *
 * Sets up a scratch directory simulating a downstream consumer
 * project with sample files containing @getloopscale/loopzero-sdk references.
 * Runs the codemod with --write --root <scratch> and verifies:
 *   - package.json's name + dep block keys renamed.
 *   - Source imports rewritten.
 *   - Markdown references rewritten.
 *   - Sub-package specifiers (`@getloopscale/loopzero-sdk-memory`) untouched.
 *   - Backup .bak files created when --backup flag passed.
 *
 * Also runs dry-run mode to verify it does NOT modify anything.
 */

import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const CODEMOD = join(__dirname, "..", "bin", "codemod.mjs");

const failures = [];

async function setupScratch() {
  const cwd = await mkdtemp(join(tmpdir(), "codemod-test-"));
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify(
      {
        name: "consumer-app",
        version: "0.1.0",
        dependencies: {
          "@getloopscale/loopzero-sdk": "^1.7.0",
          "@getloopscale/loopzero-sdk-memory": ">=0.1.0",
        },
        devDependencies: {
          "@getloopscale/loopzero-sdk": "^1.7.0",
        },
      },
      null,
      2,
    ),
  );
  await mkdir(join(cwd, "src"), { recursive: true });
  await writeFile(
    join(cwd, "src", "index.ts"),
    `import { Memory } from "@getloopscale/loopzero-sdk";\nimport { createInMemoryMarkdownProvider } from "@getloopscale/loopzero-sdk-memory";\nexport { Memory };\n`,
  );
  await mkdir(join(cwd, "docs"), { recursive: true });
  await writeFile(
    join(cwd, "docs", "guide.md"),
    `# Guide\n\nWe use \`@getloopscale/loopzero-sdk\` for agents and \`@getloopscale/loopzero-sdk-memory\` for memory.\n`,
  );
  return cwd;
}

async function teardown(cwd) {
  await rm(cwd, { recursive: true, force: true });
}

async function runCodemod(cwd, extraArgs = []) {
  return spawnSync("node", [CODEMOD, "--root", cwd, ...extraArgs], {
    encoding: "utf8",
    timeout: 30000,
  });
}

// Helpers — absorb conditional branches so per-test cognitive complexity
// stays under biome's limit while keeping assertion intent obvious.
function pushFail(condition, message) {
  if (condition) failures.push(message);
}

function assertContains(text, fragment, label) {
  pushFail(!text.includes(fragment), `${label}: missing "${fragment}"`);
}

function assertAbsent(text, fragment, label) {
  pushFail(text.includes(fragment), `${label}: still contains "${fragment}"`);
}

function assertPkgKeyMoved(pkg, block, expectedValue, label) {
  const deps = pkg[block] ?? {};
  pushFail(
    deps["@getloopscale/loopzero-sdk-core"] !== expectedValue,
    `${label}: ${block}[@getloopscale/loopzero-sdk-core] !== ${JSON.stringify(expectedValue)}`,
  );
  pushFail(
    deps["@getloopscale/loopzero-sdk"] !== undefined,
    `${label}: ${block} still has @getloopscale/loopzero-sdk key`,
  );
}

async function testDryRunDoesNotModify() {
  const cwd = await setupScratch();
  try {
    const before = await readFile(join(cwd, "src", "index.ts"), "utf8");
    const result = await runCodemod(cwd);
    if (result.status !== 0) {
      failures.push(`dry-run exit: ${result.status}`);
      return;
    }
    const after = await readFile(join(cwd, "src", "index.ts"), "utf8");
    if (before !== after) {
      failures.push("dry-run modified source file");
    }
    const pkg = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
    if (pkg.dependencies["@getloopscale/loopzero-sdk-core"] !== undefined) {
      failures.push("dry-run modified package.json");
    }
    if (!result.stdout.includes("Mode: DRY-RUN")) {
      failures.push("dry-run output missing 'Mode: DRY-RUN' header");
    }
  } finally {
    await teardown(cwd);
  }
}

async function testWriteMode() {
  const cwd = await setupScratch();
  try {
    const result = await runCodemod(cwd, ["--write"]);
    if (result.status !== 0) {
      failures.push(`write exit: ${result.status}`);
      return;
    }
    // package.json: dep key renamed, sub-package untouched.
    const pkg = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
    assertPkgKeyMoved(pkg, "dependencies", "^1.7.0", "write");
    assertPkgKeyMoved(pkg, "devDependencies", "^1.7.0", "write");
    pushFail(
      pkg.dependencies["@getloopscale/loopzero-sdk-memory"] !== ">=0.1.0",
      "sub-package @getloopscale/loopzero-sdk-memory was touched (should NOT be)",
    );
    // src/index.ts: import rewritten, sub-package import preserved.
    const ts = await readFile(join(cwd, "src", "index.ts"), "utf8");
    assertContains(ts, 'from "@getloopscale/loopzero-sdk-core"', "source import");
    assertAbsent(ts, 'from "@getloopscale/loopzero-sdk"', "source import");
    assertContains(ts, 'from "@getloopscale/loopzero-sdk-memory"', "sub-package import");
    // docs/guide.md: rewritten + sub-package preserved.
    const md = await readFile(join(cwd, "docs", "guide.md"), "utf8");
    assertContains(md, "`@getloopscale/loopzero-sdk-core`", "markdown reference");
    assertContains(md, "`@getloopscale/loopzero-sdk-memory`", "sub-package markdown");
  } finally {
    await teardown(cwd);
  }
}

async function testBackupMode() {
  const cwd = await setupScratch();
  try {
    const result = await runCodemod(cwd, ["--write", "--backup"]);
    if (result.status !== 0) {
      failures.push(`backup-write exit: ${result.status}`);
      return;
    }
    // .bak files should exist next to modified files.
    let backupPkg;
    try {
      backupPkg = await readFile(join(cwd, "package.json.bak"), "utf8");
    } catch {
      failures.push("package.json.bak NOT created");
      return;
    }
    const parsedBak = JSON.parse(backupPkg);
    if (parsedBak.dependencies["@getloopscale/loopzero-sdk"] !== "^1.7.0") {
      failures.push("package.json.bak does not match pre-write content");
    }
    try {
      await readFile(join(cwd, "src", "index.ts.bak"), "utf8");
    } catch {
      failures.push("src/index.ts.bak NOT created");
    }
  } finally {
    await teardown(cwd);
  }
}

async function testEdgeCaseImportShapes() {
  // Hardens the codemod against real-world consumer patterns that
  // the 3 baseline scenarios above didn't exercise:
  //   - Sub-path specifiers (`@getloopscale/loopzero-sdk/agent` → `@getloopscale/loopzero-sdk-core/agent`)
  //   - peerDependencies + peerDependenciesMeta rewrite
  //   - Single-quoted imports, type-only imports
  //   - Namespace imports, dynamic imports, re-exports
  //   - Sub-package sub-path stays untouched
  //     (`@getloopscale/loopzero-sdk-memory/internal/foo` MUST NOT become `-core`)
  const cwd = await mkdtemp(join(tmpdir(), "codemod-edge-test-"));
  try {
    await writeFile(
      join(cwd, "package.json"),
      JSON.stringify(
        {
          name: "edge-consumer",
          version: "0.1.0",
          peerDependencies: { "@getloopscale/loopzero-sdk": ">=1.7.0" },
          peerDependenciesMeta: { "@getloopscale/loopzero-sdk": { optional: false } },
          optionalDependencies: { "@getloopscale/loopzero-sdk": "^1.7.0" },
        },
        null,
        2,
      ),
    );
    await mkdir(join(cwd, "src"), { recursive: true });
    await writeFile(
      join(cwd, "src", "shapes.ts"),
      [
        // Single-quoted, type-only — common in TS strict codebases.
        `import type { Agent } from '@getloopscale/loopzero-sdk';`,
        // Sub-path specifier — rewrite to @getloopscale/loopzero-sdk-core/agent.
        `import { defineRoute } from "@getloopscale/loopzero-sdk/agent";`,
        // Namespace import.
        `import * as LoopScale from "@getloopscale/loopzero-sdk";`,
        // Re-export.
        `export { Memory } from "@getloopscale/loopzero-sdk";`,
        // Dynamic import.
        `const sdk = await import("@getloopscale/loopzero-sdk");`,
        // Sub-package sub-path — MUST stay untouched.
        `import { x } from "@getloopscale/loopzero-sdk-memory/internal/foo";`,
        // Sub-package bare — MUST stay untouched.
        `import { y } from "@getloopscale/loopzero-sdk-budget";`,
        `void [Agent, LoopScale, sdk, defineRoute, Memory, x, y];`,
      ].join("\n"),
    );
    const result = await runCodemod(cwd, ["--write"]);
    if (result.status !== 0) {
      failures.push(`edge-shapes exit: ${result.status}`);
      return;
    }
    const pkg = JSON.parse(await readFile(join(cwd, "package.json"), "utf8"));
    assertPkgKeyMoved(pkg, "peerDependencies", ">=1.7.0", "edge");
    assertPkgKeyMoved(pkg, "optionalDependencies", "^1.7.0", "edge");
    // peerDependenciesMeta value is an object, so use bespoke checks.
    pushFail(
      pkg.peerDependenciesMeta?.["@getloopscale/loopzero-sdk-core"]?.optional !== false,
      "peerDependenciesMeta key NOT renamed",
    );
    pushFail(
      pkg.peerDependenciesMeta?.["@getloopscale/loopzero-sdk"] !== undefined,
      "peerDependenciesMeta still has old @getloopscale/loopzero-sdk key",
    );
    const ts = await readFile(join(cwd, "src", "shapes.ts"), "utf8");
    const expected = [
      [`import type { Agent } from '@getloopscale/loopzero-sdk-core';`, "type-only single-quoted"],
      [
        `import { defineRoute } from "@getloopscale/loopzero-sdk-core/agent";`,
        "sub-path specifier",
      ],
      [`import * as LoopScale from "@getloopscale/loopzero-sdk-core";`, "namespace import"],
      [`export { Memory } from "@getloopscale/loopzero-sdk-core";`, "re-export"],
      [`const sdk = await import("@getloopscale/loopzero-sdk-core");`, "dynamic import"],
      [
        `import { x } from "@getloopscale/loopzero-sdk-memory/internal/foo";`,
        "sub-package sub-path preserved",
      ],
      [`import { y } from "@getloopscale/loopzero-sdk-budget";`, "sub-package bare preserved"],
    ];
    for (const [line, label] of expected) {
      assertContains(ts, line, `shape "${label}"`);
    }
    // Negative: no bare `@getloopscale/loopzero-sdk` (without -core or -memory etc.) should remain.
    // Strip all sub-packages and assert no bare @getloopscale/loopzero-sdk lingers.
    const stripped = ts.replace(/@getloopscale\/loopzero-sdk-[a-z-]+/g, "");
    pushFail(
      /@getloopscale\/loopzero-sdk(?!-)/.test(stripped),
      "source still contains bare @getloopscale/loopzero-sdk after rewrite",
    );
  } finally {
    await teardown(cwd);
  }
}

(async () => {
  await testDryRunDoesNotModify();
  await testWriteMode();
  await testBackupMode();
  await testEdgeCaseImportShapes();
  if (failures.length > 0) {
    console.error("codemod integration test FAILED:");
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log("codemod integration test PASSED (4 scenarios).");
})();
