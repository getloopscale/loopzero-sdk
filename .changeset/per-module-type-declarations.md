---
"loopzero-acp": patch
"loopzero-cli": patch
"loopzero-memory-honcho": patch
"loopzero-memory-loopmem": patch
"loopzero-memory-mem0": patch
"loopzero-memory-supermemory": patch
"loopzero-sdk-budget": patch
"loopzero-sdk-cache": patch
"loopzero-sdk-handoff": patch
"loopzero-sdk-memory": patch
"loopzero-sdk-pty": patch
"loopzero-sdk-tools": patch
"loopzero-sdk": patch
"loopzero-skills-registry": patch
"loopzero-storage-postgres": patch
---

The type declarations are now one `.d.ts` file per source module, written by TypeScript 7, in place of one bundled file per entry point. The exported names and their types are the same: a comparison of every entry point under `moduleResolution: node16`, before and after, found no export added or removed and no type changed. What a reader can notice is the layout under `dist/` (in `loopzero-sdk-tools` the per-module files sit under `dist/types/`) and the editor tooltip of 19 exports. The bundler had attached the comment at the top of their source file to the first declaration below it, so `EvictReason` described itself as the live agent cache and `AsyncSemaphore` carried an `@internal` tag. Each of the 19 now has its own description.
