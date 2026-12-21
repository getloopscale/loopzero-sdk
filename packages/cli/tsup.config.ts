import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

/**
 * Tsup config for loopzero-cli.
 *
 * Three entries:
 *  - `index.ts` — programmatic library API (exports `main`).
 *  - `bin/loopzero-sdk.ts` — executable with shebang preserved.
 *  - `dev/ts-hooks.ts` — the module `loopzero-sdk dev` passes to `node --import`. It is located at
 *    runtime by path, so it must stay a separate file (see `src/dev/runner.ts`).
 *
 * `SDK_VERSION` is injected at build time (EC-L fix from edge-case review):
 * `init` templates substitute `{{sdkVersion}}` with a real semver from the
 * sibling SDK package — NEVER `workspace:*`, which would break scaffolded
 * projects outside the monorepo.
 */
function readSdkVersion(): string {
  const pkg = JSON.parse(readFileSync(new URL("../sdk/package.json", import.meta.url), "utf8")) as {
    version: string;
  };
  return pkg.version;
}

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "bin/loopzero-sdk": "src/bin/loopzero-sdk.ts",
    "dev/ts-hooks": "src/dev/ts-hooks.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  outDir: "dist",
  target: "node22",
  platform: "node",
  external: [
    "loopzero-sdk",
    "@clack/prompts",
    "commander",
    "picocolors",
    "esbuild-wasm",
    "get-tsconfig",
    "zod",
  ],
  define: {
    __SDK_VERSION__: JSON.stringify(readSdkVersion()),
    __CLI_VERSION__: JSON.stringify(
      (
        JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as {
          version: string;
        }
      ).version,
    ),
  },
  banner: ({ format }) => ({
    js: format === "esm" ? "" : "",
  }),
  // Preserve shebang on the bin entry.
  esbuildOptions(options) {
    options.banner = options.banner ?? {};
    options.banner.js = "";
  },
});
