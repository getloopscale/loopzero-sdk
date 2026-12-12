import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
  },
  format: ["esm", "cjs"],
  // Declarations come from TypeScript 7 (tools/declaration-emit/emit.mjs), not from tsup.
  dts: false,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  outDir: "dist",
  target: "node22",
  platform: "node",
  // EC-2 absorbed (SDK 2.0 plan T3.1): keep loopzero-* external so tsup
  // does NOT bundle a copy of sdk-core (Agent, BudgetTracker contract)
  // inside sdk-budget's dist. Without this regex, the split's bundle-size
  // win evaporates.
  external: [/^loopzero-/],
  outExtension({ format }) {
    return { js: format === "esm" ? ".js" : ".cjs" };
  },
});
