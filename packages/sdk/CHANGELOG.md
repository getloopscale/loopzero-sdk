# Changelog

All notable changes to `@getloopscale/sdk` are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- Initial package scaffold: dual ESM+CJS build via tsup 8, types-first `exports` map with sub-paths for `.` and `./errors` (initial scaffold).
- Public type contract from [`docs.md`](../../docs.md): `Agent`, `Run`, `SDKMessage`, `InteractionUpdate`, `ConversationTurn`, `McpServerConfig`, etc. (initial scaffold).
- Error class hierarchy: `LoopZeroAgentError`, `AuthenticationError`, `RateLimitError`, `ConfigurationError`, `IntegrationNotConnectedError`, `NetworkError`, `UnknownAgentError`, `UnsupportedRunOperationError` (initial scaffold).
- Smoke test verifying public API is importable and error classes instantiate correctly (initial scaffold).

### Not yet implemented
- `Agent.create()`, `Agent.prompt()`, `Agent.resume()`, `Agent.list()`, `Agent.get()`, `Agent.listRuns()`, `Agent.getRun()`, `Agent.archive()`, `Agent.unarchive()`, `Agent.delete()` — all throw on call.
- `LoopZero.me()`, `LoopZero.models.list()`, `LoopZero.repositories.list()` — all throw on call.
- Local runtime adapter (will wrap `the-agent-core` + `the-provider-layer`).
- Cloud runtime adapter (will call LoopScale PaaS once it reaches general availability).
- MCP server discovery from `.loopzero/mcp.json` / `~/.loopzero/mcp.json`.
- File-based subagents from `.loopzero/agents/*.md`.
- File-based hooks from `.loopzero/hooks.json`.
