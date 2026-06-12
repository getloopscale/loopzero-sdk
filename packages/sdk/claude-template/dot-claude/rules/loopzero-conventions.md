# LoopZero SDK Conventions

## Agent lifecycle
- Always use `Agent.create()` to create agents — NEVER `new Agent()`
- Always call `agent.dispose()` or use `await using` when done
- Use `Agent.prompt()` for one-shot operations (auto-disposes)

## Imports
- Use `@getloopscale/loopzero-sdk` for core (Agent, defineTool, Memory)
- Use `@getloopscale/loopzero-sdk/errors` for error types
- Use `@getloopscale/loopzero-sdk/subscription` for SSE/WebSocket
- Use `@getloopscale/loopzero-sdk/rag` for retrievers, rerankers, splitters
- Use `@getloopscale/loopzero-sdk/cron` for scheduled jobs
- Use `@getloopscale/loopzero-sdk/eval` for evaluation
- Use `@getloopscale/loopzero-sdk/workflow` for workflows
- NEVER import from `@getloopscale/loopzero-sdk/internal/...`
- NEVER import from `@getloopscale/loopzero-sdk/dist/...`

## Tools
- Tool `inputSchema` MUST use Zod schemas — NEVER `any` or untyped objects
- Tool `execute` MUST return a serializable value

## DI
- Use `@Injectable()` + `@Inject()` from `@getloopscale/loopzero-di`
- NEVER manually `new` a service — let the container resolve it

## Error handling
- Catch `LoopZeroAgentError` (base class) and check `error.code`
- NEVER silently swallow errors — log with context or rethrow

## Gateways
- One gateway per agent instance
- Configure via `defineGateway()` from the specific gateway package
