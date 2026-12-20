import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", workflows: "src/workflows.ts" },
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  outDir: "dist",
  target: "node22",
  platform: "node",
  // `import.meta.url` in the CommonJS build, for the path of the workflow bundle.
  shims: true,
  external: [/^@temporalio\//, "loopzero-sdk"],
});
