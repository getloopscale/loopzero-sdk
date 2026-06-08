# `loopzero-sdk` packages

This monorepo ships **24 packages** organized in **5 families**. The family lets you find a package by what it does, not by alphabetical position.

> **SDK 2.0 split in progress (Phase 9 / T9.1).** This table reflects the current state of the migration plan. See `docs/migration/1-x-to-2-0.md` for the consumer migration guide and `.claude/knowledge-base/plans/sdk-2-0-package-split-plan.md` for the full plan.

## Families

### Core — agent runtime + extensions + data layer

| Package | Status | Purpose |
|---|---|---|
| `@getloopscale/loopzero-sdk` | **1.7.0 → 2.0.0** (pending rename to `@getloopscale/loopzero-sdk-core`) | Agent kernel: `Agent`, `AgentBuilder`, `AgentFactory`, `defineTool`, runtime loop, plugin foundation, persistence primitives. |
| `@getloopscale/loopzero-sdk-cache` | **0.1.0** ✓ | Semantic LLM response cache. Integrates via Plugin protocol. Extracted in Phase 3. |
| `@getloopscale/loopzero-sdk-tools` | **0.1.0** ✓ | Built-in tools (read-file, list-dir, search-text, git-diff, subprocess, run-vitest). Extracted in Phase 5. |
| `@getloopscale/loopzero-sdk-memory` | _pending Phase 1_ | Memory subsystem (embeddings, dreaming, storage adapters). Currently inside `@getloopscale/loopzero-sdk`. |
| `@getloopscale/loopzero-sdk-budget` | _pending Phase 2_ | Token/USD budget enforcement + pricing registry. Currently inside `@getloopscale/loopzero-sdk`. |
| `@getloopscale/loopzero-sdk-handoff` | _pending Phase 4_ | Inter-agent dispatch. Currently inside `@getloopscale/loopzero-sdk`. |
| `@getloopscale/loopzero-orm` | 0.1.0 | Lightweight ORM atop better-sqlite3. |
| `@getloopscale/loopzero-di` | 0.1.0 | Dependency-injection container. |
| `@getloopscale/loopzero-di-agent` | 0.1.0 | Decorator-driven Agent factory atop `@getloopscale/loopzero-di`. |

### Channels — agent-to-channel adapters

| Package | Purpose |
|---|---|
| `@getloopscale/loopzero-gateway` | Core abstractions for channel adapters. |
| `@getloopscale/loopzero-gateway-telegram` | Telegram bot integration. |
| `@getloopscale/loopzero-gateway-slack` | Slack bot integration. |
| `@getloopscale/loopzero-gateway-whatsapp` | WhatsApp Cloud API integration. |
| `@getloopscale/loopzero-gateway-teams` | Microsoft Teams integration. |
| `@getloopscale/loopzero-gateway-email` | SMTP/IMAP email channel. |
| `@getloopscale/loopzero-gateway-sms` | Twilio SMS channel. |
| `@getloopscale/loopzero-gateway-mattermost` | Mattermost channel. |
| `@getloopscale/loopzero-gateway-line` | LINE messaging API. |
| `@getloopscale/loopzero-gateway-matrix` | Matrix protocol. |
| `@getloopscale/loopzero-gateway-discord` | Discord bot integration. |

### Memory adapters — external memory backends

| Package | Purpose |
|---|---|
| `@getloopscale/loopzero-memory-honcho` | Honcho.dev memory backend. |
| `@getloopscale/loopzero-memory-mem0` | mem0.ai memory backend. |
| `@getloopscale/loopzero-memory-supermemory` | supermemory.ai memory backend. |

### React — React-side hooks and components

| Package | Purpose |
|---|---|
| `@getloopscale/loopzero-react` | React hooks bound to `@getloopscale/loopzero-sdk` (`useAgent`, `useAgentRun`, etc.). |

### Integrations — protocol adapters + tooling

| Package | Purpose |
|---|---|
| `@getloopscale/loopzero-acp` | Agent Client Protocol (ACP) server adapter. |
| `@getloopscale/loopzero-skills-google-workspace` | Google Workspace skills (Gmail, Calendar, Drive). |
| `@getloopscale/loopzero-cli` | `loopzero` CLI binary (init, dev, inspect, eval, acp). |

## SDK 2.0 split status

See `.claude/knowledge-base/plans/sdk-2-0-progress.md` for the running progress log.

| Phase | Task | Status |
|---|---|---|
| 0 | Baseline subsystem map + bundle snapshot | ✅ DONE |
| 1 | Extract `@getloopscale/loopzero-sdk-memory` | ⏳ pending |
| 2 | Extract `@getloopscale/loopzero-sdk-budget` | ⏳ pending |
| 3 | Extract `@getloopscale/loopzero-sdk-cache` | ✅ DONE |
| 4 | Extract `@getloopscale/loopzero-sdk-handoff` | ⏳ pending |
| 5 | Extract `@getloopscale/loopzero-sdk-tools` | ✅ DONE |
| 6 | Rename `@getloopscale/loopzero-sdk` → `@getloopscale/loopzero-sdk-core@2.0.0` | ⏳ pending |
| 7 | Cohort bump 21 dependent packages | ⏳ pending |
| 8 | Codemod jscodeshift | ✅ DONE |
| 9 | Documentation (this file) | ✅ in progress |
| 10 | CI bundle budget gate | ✅ DONE |

## License

Apache-2.0.
