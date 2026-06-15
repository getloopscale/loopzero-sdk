# @getloopscale/loopzero-sdk — TypeScript SDK for AI Agents

Build AI agents that run locally or in the cloud. Same code, same API, pick your runtime.

## Setup

```bash
npm install @getloopscale/loopzero-sdk
```

Set your API key:
```bash
export LOOPZERO_API_KEY="your-key"
```

## Import Map

```typescript
import { Agent } from "@getloopscale/loopzero-sdk";                         // Core: Agent, Run, SDKMessage
import { defineTool } from "@getloopscale/loopzero-sdk";                     // Tool definitions
import { LoopZeroAgentError } from "@getloopscale/loopzero-sdk/errors";       // Error hierarchy
import { Cron } from "@getloopscale/loopzero-sdk/cron";                      // Scheduled jobs
import { Eval } from "@getloopscale/loopzero-sdk/eval";                      // Evaluation suite
import { Workflow } from "@getloopscale/loopzero-sdk/workflow";               // Multi-step workflows
import { defineSubscription } from "@getloopscale/loopzero-sdk/subscription"; // SSE/WebSocket subscriptions
import { VectorRetriever } from "@getloopscale/loopzero-sdk/rag";            // RAG: retrievers, rerankers, splitters
import { defineSubAgent } from "@getloopscale/loopzero-sdk/a2a";             // Agent-to-agent delegation
import { SandboxBackend } from "@getloopscale/loopzero-sdk/sandbox";         // Sandbox backends
import { defineAuth } from "@getloopscale/loopzero-sdk/server/auth";         // Authentication
import { TaskStore } from "@getloopscale/loopzero-sdk/task-store";           // Task persistence
import { createClient } from "@getloopscale/loopzero-sdk/client";            // HTTP client
```

## Quick Start

```typescript
const agent = await Agent.create({
  apiKey: process.env.LOOPZERO_API_KEY!,
  model: { id: "google/gemini-2.0-flash-001" },
  local: { cwd: process.cwd() },
});

const run = await agent.send("Summarize this repository");
for await (const event of run.stream()) {
  if (event.type === "assistant") console.log(event.content);
}

agent.dispose(); // Always clean up
```

## Core Patterns

### Agent lifecycle
- `Agent.create(options)` — create an agent (local or cloud)
- `agent.send(prompt)` — send a message, get a Run
- `run.stream()` — AsyncGenerator of SDKMessage events
- `agent.dispose()` — clean up resources (or use `await using`)
- `Agent.prompt(options, prompt)` — one-shot: create, send, dispose

### Tool definition
```typescript
const searchTool = defineTool({
  name: "search",
  description: "Search the web",
  inputSchema: z.object({ query: z.string() }),
  execute: async ({ query }) => ({ results: await search(query) }),
});
```

### Streaming events (SDKMessage)
- `{ type: "assistant", content }` — text from the model
- `{ type: "tool_use", name, input }` — tool call
- `{ type: "tool_result", name, output }` — tool response
- `{ type: "status", status }` — run status change
- `{ type: "error", error }` — error event
- `{ type: "usage", tokens }` — token usage update

### Error handling
```typescript
try {
  await agent.send("...");
} catch (e) {
  if (e instanceof LoopZeroAgentError) {
    console.error(e.code, e.message); // typed error with code
  }
}
```

### DI decorators (`@getloopscale/loopzero-di` + `@getloopscale/loopzero-di-agent`)
```typescript
import { Injectable, Container } from "@getloopscale/loopzero-di";
import { Tool, Workflow, Cron, InjectAgent } from "@getloopscale/loopzero-di-agent";

@Injectable()
class MyService {
  @Tool({ name: "search", description: "Search" })
  searchTool!: ToolOptions;

  @Cron({ schedule: "*/5 * * * *" })
  cleanup() { /* runs every 5 min */ }
}
```

### Gateways
```typescript
import { defineGateway } from "@getloopscale/loopzero-gateway-telegram"; // or -slack, -discord, etc.
const gateway = defineGateway({ token: process.env.BOT_TOKEN });
```

Available: telegram, slack, discord, whatsapp, teams, email, sms, mattermost, line, matrix.

## Anti-patterns

- NEVER import from `@getloopscale/loopzero-sdk/internal/...` — internal paths are not public API
- NEVER import from `@getloopscale/loopzero-sdk/dist/...` — use the exports map above
- NEVER forget `agent.dispose()` — causes resource leaks
- NEVER use `new Agent()` — always use `Agent.create()`
- NEVER use `any` for tool input schemas — use Zod schemas

## Packages

| Package | Purpose |
|---------|---------|
| `@getloopscale/loopzero-sdk` | Core SDK (Agent, Run, Tools, Memory, Streaming) |
| `@getloopscale/loopzero-di` | Dependency injection container |
| `@getloopscale/loopzero-di-agent` | 15 agentic decorators for DI |
| `@getloopscale/loopzero-gateway-*` | Platform gateways (Telegram, Slack, etc.) |
| `@getloopscale/loopzero-react` | React hooks for agent UIs |

## Configuration

Project config lives in `.loopzero/`:
- `.loopzero/mcp.json` — MCP server configuration
- `.loopzero/hooks.json` — lifecycle hooks
- `.loopzero/agents/*.md` — agent instruction files

Environment variables:
- `LOOPZERO_API_KEY` — API key (required)
- `LOOPZERO_MODEL_ID` — default model override
