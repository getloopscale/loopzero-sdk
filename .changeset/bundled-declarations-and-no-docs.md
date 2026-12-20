---
"loopzero-acp": patch
"loopzero-agent-adapters": patch
"loopzero-cli": patch
"loopzero-livekit": patch
"loopzero-memory-honcho": patch
"loopzero-memory-loopmem": patch
"loopzero-memory-mem0": patch
"loopzero-memory-supermemory": patch
"loopzero-rag": patch
"loopzero-sandbox-cloudflare": patch
"loopzero-sandbox-daytona": patch
"loopzero-sandbox-modal": patch
"loopzero-sandbox-vercel": patch
"loopzero-sdk-budget": patch
"loopzero-sdk-cache": patch
"loopzero-sdk-handoff": patch
"loopzero-sdk-memory": patch
"loopzero-sdk-pty": patch
"loopzero-sdk-tools": patch
"loopzero-sdk": patch
"loopzero-skills-registry": patch
"loopzero-storage-postgres": patch
"loopzero-workflow-inngest": patch
"loopzero-workflow-temporal": patch
---

Type declarations are now emitted by tsup's `dts` option: each entry point ships one bundled `.d.ts` and one `.d.cts`, in place of the per-module declaration tree the build wrote before. Every subpath and condition in `exports` still resolves to its types. A deep import into a declaration file under `dist/` that is not an `exports` entry no longer resolves.

`loopzero-sdk` no longer ships the `docs/` directory, so `node_modules/loopzero-sdk/docs/harness-capability-map.md` and `docs/error-codes.md` are gone, and the package READMEs no longer point at them.
