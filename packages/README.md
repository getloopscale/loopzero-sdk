# `loopzero-sdk` packages

This monorepo ships the Agent-AI **Harness**, organized in **3 families**. The family lets you find a package by what it does, not by alphabetical position.

> **No version numbers here, on purpose.** They were listed once and every one of the seven went
> stale — `@getloopscale/loopzero-sdk` read 4.2.1 against a published 4.53.1, `@getloopscale/loopzero-sdk-tools` 0.11.1 against
> 0.27.0. A number labelled "indicative" that is fifty releases out is not a hint, it is a trap for
> anyone pinning from it. Read `package.json`, or `npm view @getloopscale/loopzero-<name> version`. `@getloopscale/loopzero-sdk`
> is the only 4.x line; the satellites version independently, so their numbers never line up.

> **Monorepo cohesion split (2026-06-18, plan `monorepo-cohesion-split`).** The non-Harness clusters were extracted to sibling repos so the SDK is a coherent harness ("LEGO pieces to build any agent"). See the "Extracted to sibling repos" section below.

> **Looking for a symbol rather than a package?** Two generated references ship inside
> `@getloopscale/loopzero-sdk` and are the authority when any prose here disagrees with them:
> `docs/harness-capability-map.md` (every public symbol and the exact specifier to import it from)
> and `docs/error-codes.md` (every `code` an error can carry, and where it is raised). Both are
> produced by `pnpm --filter @getloopscale/loopzero-sdk build` (the capability map from the built declarations, the error
> codes from the source), git-ignored and shipped in the package, so they cannot drift silently.

## Families

### Core — agent runtime + extensions + data layer

| Package | Purpose |
|---|---|
| `@getloopscale/loopzero-sdk` | Agent kernel: `Agent.create`, `AgentBuilder`, `AgentFactory.create`, `Tool.create`, runtime loop, plugin foundation, persistence primitives, MCP, hooks, providers, subscription/a2a/sandbox/client/server sub-paths. (SE36 v3.0 collapsed the `define*`/`create*` factories to the uniform `X.create` surface.) |
| `@getloopscale/loopzero-sdk-cache` | Semantic LLM response cache, in two modes that behave differently. `consult`/`remember` short-circuit: a hit returns the stored answer and the provider is never called. `asPlugin()` does NOT — it hands the stored answer back as `recalledContext`, which the agent loop injects as a `<memory-context>` block before the prompt, and the request still goes to the provider. Pick the mode by which of those you wanted. |
| `@getloopscale/loopzero-sdk-tools` | Built-in tools (read-file, list-dir, search-text, git-diff, subprocess, run-vitest). |
| `@getloopscale/loopzero-sdk-memory` | `MemoryProvider` port consumer — markdown store with disk-backed session-summary write/recall + `memory_remember` / `memory_search` tools + agent-scope privacy filter. |
| `@getloopscale/loopzero-sdk-budget` | `BudgetTracker` port consumer + USD pricing tracker. |
| `@getloopscale/loopzero-skills-registry` | Skill package format, SemVer resolution, verified `downloadSkill` and atomic `installSkill` for `SKILL.md` folders. |
| `@getloopscale/loopzero-sdk-handoff` | Inter-agent dispatch via plugin protocol. `Handoff.asPlugin()` + lazy-loaded `internal/tool-injector`. The receiving agent currently starts with an EMPTY history in both wirings (`{ messages: [] }`, history replay deferred), so it does not see the message that triggered the handoff. |
| `@getloopscale/loopzero-sdk-pty` | `PtyInteractiveBackend` — `node-pty`-backed `InteractiveProvider` for the interactive-shell tools. Opt-in; isolates the native module so core/`sdk-tools` stay surface-agnostic (terminal / desktop / cluster). |

### Memory adapters — external memory backends

| Package | Purpose |
|---|---|
| `@getloopscale/loopzero-memory-honcho` | Honcho.dev memory backend. |
| `@getloopscale/loopzero-memory-mem0` | mem0.ai memory backend. |
| `@getloopscale/loopzero-memory-supermemory` | supermemory.ai memory backend. |

### Integrations — protocol adapters + tooling

| Package | Purpose |
|---|---|
| `@getloopscale/loopzero-acp` | Agent Client Protocol (ACP) server adapter. |
| `@getloopscale/loopzero-cli` | `loopzero-sdk` CLI binary (init, dev, inspect, eval, acp). |
| `@getloopscale/loopzero-codemod-sdk-2-0` | **DEPRECATED (archived 2026-07-09)** — codemod for an abandoned `@getloopscale/loopzero-sdk` → `@getloopscale/loopzero-sdk-core` rename; `@getloopscale/loopzero-sdk-core` never shipped (npm 404). Do not use. |
| `@getloopscale/loopzero-codemod-sdk-3-0` | Consumer migration codemod for the SDK 2.x → 3.0 SE36 rename (`defineTool`/`createSquad`/… → `X.create`). jscodeshift-based. |
| `@getloopscale/loopzero-sdk-peer-integration-tests` | **Private, test-only (not published).** Integration tests for `@getloopscale/loopzero-sdk` ↔ `@getloopscale/loopzero-sdk-memory` peer routing. Lives outside `@getloopscale/loopzero-sdk` so the core does not devDepend on its own satellite (breaks the turbo build-ordering cycle; SE43 DoD#3). |

## Extracted to sibling repos (2026-06-18)

These clusters left the Harness monorepo (history-preserving `git filter-repo`). They consume `@getloopscale/loopzero-sdk` as a published npm dependency.

| Cluster | New repo | Packages |
|---|---|---|
| Backend-DX | `loopzero-di` | `@getloopscale/loopzero-di`, `@getloopscale/loopzero-di-agent`, `@getloopscale/loopzero-orm` |
| Gateways | `loopzero-gateways` | `@getloopscale/loopzero-gateway` + `gateway-{telegram,discord,slack,whatsapp,teams,email,sms,line,matrix,mattermost}` |
| React | `loopzero-react` | `@getloopscale/loopzero-react` |
| RAG | `loopzero-rag` | `@getloopscale/loopzero-rag` (was `@getloopscale/loopzero-sdk/rag`) |
| Voice | `loopzero-voice` | `@getloopscale/loopzero-voice` (was embedded in the SDK) |
| Skills (Google Workspace) | `loopzero-skills-google-workspace` → Skills pillar | `@getloopscale/loopzero-skills-google-workspace` |

## SDK 2.0 split status

The earlier "SDK 2.0 package split" extracted the `@getloopscale/loopzero-sdk-*` extensions out of the kernel. That work is reflected in the Core family above; the cohesion split (2026-06-18) then removed the non-Harness clusters entirely. Historical status table:

| Phase | Task | Status |
|---|---|---|
| 0 | Baseline subsystem map + bundle snapshot | ✅ DONE |
| 1 | Extract `@getloopscale/loopzero-sdk-memory` | ✅ DONE |
| 2 | Extract `@getloopscale/loopzero-sdk-budget` | ✅ DONE |
| 3 | Extract `@getloopscale/loopzero-sdk-cache` | ✅ DONE |
| 4 | Extract `@getloopscale/loopzero-sdk-handoff` | ✅ DONE |
| 5 | Extract `@getloopscale/loopzero-sdk-tools` | ✅ DONE |
| 6 | Rename `@getloopscale/loopzero-sdk` → `@getloopscale/loopzero-sdk-core` | ⏳ deferred (not required by cohesion split) |
| 7 | Cohort bump dependent packages | ⏳ operator step |
| 8 | Codemod jscodeshift | ✅ DONE |
| 9 | Documentation (this file) | ✅ DONE |
| 10 | CI bundle budget gate | ✅ DONE |

## License

Apache-2.0.
