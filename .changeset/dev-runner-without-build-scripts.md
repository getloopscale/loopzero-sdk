---
"loopzero-cli": patch
---

`pnpm add -D loopzero-cli` exited 1 under pnpm 11, which refuses dependency build scripts unless they are approved: the CLI depended on `tsx`, and `tsx` pulls in `esbuild`, whose postinstall script pnpm 11 blocked (#67). Nothing in the CLI's install tree runs a build script now. `loopzero-sdk dev` starts your entry with `node --watch --env-file` and transforms TypeScript in process with `esbuild-wasm` and your `tsconfig.json`, so `.ts`, `.tsx`, enums, decorators, `.js` imports that name a `.ts` file, extensionless imports and `compilerOptions.paths` aliases work as they did under tsx. A JSON file imported without `with { type: "json" }` still loads, as it did under tsx.
