---
"loopzero-cli": patch
---

`tsc --noEmit` failed in a fresh project from six of the seven `loopzero-sdk init` templates, with `Cannot find name 'process'` and `Cannot find name 'console'`, because the templates did not depend on `@types/node` (#194). Every template now lists `@types/node` `^22.19.0`, matching its Node floor, and names it in `compilerOptions.types`, so a scaffolded project type-checks after `pnpm install`.
