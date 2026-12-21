---
"loopzero-cli": minor
---

`pnpm add -D loopzero-cli` exited 1 under pnpm 11, which refuses dependency build scripts unless they are approved: the CLI depended on `tsx`, and `tsx` pulls in `esbuild`, whose postinstall script pnpm 11 blocked (#67). Nothing in the CLI's install tree runs a build script now. `loopzero-sdk dev` starts your entry with `node --watch --env-file` and transforms TypeScript in process with `esbuild-wasm` and your `tsconfig.json`, so `.ts`, `.tsx`, enums, decorators, `.js` imports that name a `.ts` file, extensionless imports and `compilerOptions.paths` aliases work as they did under tsx. A JSON file imported without `with { type: "json" }` still loads, as it did under tsx.

Projects scaffolded by `loopzero-sdk init` had the same problem, since every template put `tsx` in its dev dependencies and ran `tsx --env-file=.env src/index.ts`. The seven templates now depend on `loopzero-cli` at the version that scaffolded them: `pnpm dev` runs `loopzero-sdk dev`, which restarts on file changes, and `pnpm start` runs `loopzero-sdk dev --no-watch`, which runs the entry once. `loopzero-sdk dev` gains `--no-watch` and passes arguments after its options to the entry, so `pnpm dev "some input"` still reaches `process.argv[2]`.
