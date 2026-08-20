---
"@getloopscale/loopzero-sdk": patch
"@getloopscale/loopzero-acp": patch
"@getloopscale/loopzero-cli": patch
"@getloopscale/loopzero-sdk-budget": patch
"@getloopscale/loopzero-sdk-cache": patch
"@getloopscale/loopzero-sdk-handoff": patch
"@getloopscale/loopzero-sdk-memory": patch
"@getloopscale/loopzero-sdk-pty": patch
"@getloopscale/loopzero-sdk-tools": patch
"@getloopscale/loopzero-memory-honcho": patch
"@getloopscale/loopzero-memory-mem0": patch
"@getloopscale/loopzero-memory-supermemory": patch
---

Every published declaration file now compiles without `skipLibCheck` (#345). The
DTS rollup emitted symbols as a re-export from a chunk while omitting them from
that chunk's `import`, and dropped type-only imports from external packages —
leaving 51 unresolved references across ten of the twelve packages. Nothing broke
at runtime, and `tsc` stayed green for anyone with `skipLibCheck` on, but a
consumer running type-aware lint saw every type reached through one degrade to
`error`.

The declarations are repaired at build time from the compiler's own diagnostics.
No source or API change.
