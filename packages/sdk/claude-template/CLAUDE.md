@AGENTS.md

## Claude Code — LoopZero SDK Extensions

This project uses `@getloopscale/loopzero-sdk`. The AGENTS.md above contains the full API reference. Below are Claude Code-specific extensions.

### Available Skills (auto-loaded by domain)

These skills inject LoopZero knowledge automatically when you edit files matching their domain:

| Skill | Triggers on files matching |
|-------|---------------------------|
| `loopzero-agent-core` | `*agent*`, `*Agent*`, `sdk.*` |
| `loopzero-tools` | `*tool*`, `*Tool*` |
| `loopzero-memory` | `*memory*`, `*Memory*`, `*embed*` |
| `loopzero-di` | `*container*`, `*inject*`, `*provider*`, `*module*` |
| `loopzero-di-agent` | `*decorator*`, `*Decorator*`, `di-agent*` |
| `loopzero-gateways` | `*gateway*`, `*telegram*`, `*slack*`, `*discord*` |
| `loopzero-rag` | `*retriev*`, `*rerank*`, `*splitter*`, `*rag*` |
| `loopzero-workflows` | `*workflow*`, `*Workflow*`, `*step*` |
| `loopzero-eval` | `*eval*`, `*Eval*`, `*scorer*` |
| `loopzero-cron` | `*cron*`, `*Cron*`, `*job*`, `*schedule*` |
| `loopzero-subscriptions` | `*subscri*`, `*sse*`, `*websocket*`, `*ws.*` |
| `loopzero-errors` | `*error*`, `*Error*`, `*exception*` |
| `loopzero-config` | `.loopzero/**`, `config.*`, `loopzero.config.*` |
| `loopzero-streaming` | `*stream*`, `*Stream*`, `*SDKMessage*` |
| `loopzero-budget` | `*budget*`, `*Budget*`, `*cost*`, `*token*` |

### Settings

`.claude/settings.json` is pre-configured with safe defaults:
- Allows: `npm run *`, `pnpm *`, `git status`, `git diff`, reading `src/` and `docs/`
- Denies: `.env*` file reads, `sudo`, `rm -rf`
- Override locally: create `.claude/settings.local.json` (add to `.gitignore`)

### Customization

Add your project-specific instructions below this line. The SDK knowledge above stays current with your installed `@getloopscale/loopzero-sdk` version.

```markdown
## My Project

Build: `npm run build`
Test: `npm test`
Lint: `npm run lint`

## Architecture
- `src/agents/` — agent definitions
- `src/tools/` — tool implementations
- `src/services/` — business logic
```
