---
"loopzero-sdk": minor
---

`local.subagentSources` narrows which levels the runtime reads subagent definitions (`agents/*.md`) from. It defaults to every level `settingSources` grants and never widens them, and delegated children and a resumed agent keep it. A host that discovers its roles itself and passes them as `agents` sets it to `[]`: granting `"user"` for `mcp.json` made the runtime merge every user-level role file into that set, so a role the host had refused came back from disk ([getloopscale/loopzero#159](https://github.com/getloopscale/loopzero/issues/159)). An entry that names no level throws `ConfigurationError` with code `subagent_unknown_source`.
