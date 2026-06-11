import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
  },
  format: ["esm", "cjs"],
  dts: {
    entry: {
      index: "src/index.ts",
    },
  },
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  outDir: "dist",
  target: "node22",
  platform: "node",
  // EC-2 absorbed (SDK 2.0 plan T5.1): mark @getloopscale/loopzero-* + optional peers as
  // external. Without `^@getloopscale/loopzero-` regex, tsup bundles a copy of sdk-core
  // primitives (defineTool, CustomTool types) into sdk-tools/dist.
  external: [/^@getloopscale\/loopzero-/, "zod", "simple-git", "vitest"],
  outExtension({ format }) {
    return { js: format === "esm" ? ".js" : ".cjs" };
  },
});
