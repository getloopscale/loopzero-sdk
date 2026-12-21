import { defineConfig } from "tsup";

export default defineConfig({
  entry: { claude: "src/claude.ts", cli: "src/cli.ts", openai: "src/openai.ts" },
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  splitting: false,
  outDir: "dist",
  target: "node22",
  platform: "node",
  external: ["@anthropic-ai/claude-agent-sdk", "@openai/agents", /^loopzero-/],
});
