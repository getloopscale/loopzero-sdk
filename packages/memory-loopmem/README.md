# loopzero-memory-loopmem

[LoopMem](https://github.com/getloopscale/loop-mem) memory adapter for [`loopzero-sdk`](../sdk).

LoopMem keeps an agent's memories on your own Postgres with pgvector. This adapter talks to a
LoopMem server over its REST API with `fetch`, so it needs a running server and no other package.

## Install

```bash
pnpm add loopzero-memory-loopmem
```

## Usage

```ts
import { Agent } from "loopzero-sdk";
import { loopmemMemory } from "loopzero-memory-loopmem";

const agent = await Agent.create({
  apiKey: process.env.OPENROUTER_API_KEY,
  model: { id: "openai/gpt-4o-mini" },
  local: {},
  plugins: [
    loopmemMemory({ baseUrl: "http://127.0.0.1:8080", apiKey: process.env.LOOPMEM_API_KEY }),
  ],
  memoryContext: { userId: "alice" },
});

const id = await agent.memory.write("Alice is vegetarian.");
const facts = await agent.memory.recall("what does Alice eat?");
```

## Options

| Option | Meaning |
|---|---|
| `baseUrl` | Where the server answers. Required. |
| `apiKey` | The server's `LOOPMEM_API_KEY`, sent as a bearer token. Leave out for a server with no key. |
| `timeoutMs` | How long one request may take. Default 30000. |
| `fetch` | Replaces the global `fetch`. |
| `scope` | Which id of the context `write` and `recall` use: `user` (`ctx.userId`, the default), `agent` (`ctx.agentId`) or `session` (`ctx.sessionId`). A context without that id is refused as `invalid_input`. |

## What it does

| Call | Request | Notes |
|---|---|---|
| `write(text, ctx)` | `POST /v1/remember` with `infer: false` | The text is stored as it is, in the user scope of `ctx.userId`. |
| `write(turns, ctx)` | `POST /v1/remember` with `infer: true` | LoopMem extracts the facts. It may keep several or none; with none, the id is `loopmem:nothing-stored`. |
| `recall(query, ctx, k)` | `POST /v1/recall` with `topK` | Returns what any session of that user wrote. `k` is held to LoopMem's bound of 100. |
| `delete(id)` | `POST /v1/forget` | A soft delete on the server. |

The adapter offers the model no tools of its own, and it does not use LoopMem's skills.

## Scopes, categories and reflect

`LoopMemAdapter` (exported for direct use) also takes the scope explicitly, as `{ userId }`,
`{ agentId }` or `{ sessionId }`:

| Call | Request | Notes |
|---|---|---|
| `remember(scope, text, opts)` | `POST /v1/remember` | `infer` is `false` unless asked. `category`, `metadata`, `expiresAt` and `idempotencyKey` are sent when given. Resolves with what was stored. |
| `listScope(scope, opts)` | `GET /v1/scopes/<type>/<id>/memories` | Newest first, of one `category` when given, following the cursor up to `limit` (default 100). A memory a newer one replaced, or a forgotten one, is left out unless `includeInvalid`. |
| `reflect(scope)` | `POST /v1/reflect` | Asks the server to consolidate the scope. Needs a server with a working language model. |
| `forget(memoryId)` | `POST /v1/forget` | Takes the plain id `remember` or `listScope` returned. |

An agent's standing instructions, for example, are notes in its scope that every run reads:

```ts
const memory = new LoopMemAdapter({ baseUrl, apiKey });
await memory.remember({ agentId: "compass" }, "Answer in Portuguese.", { category: "instructions" });
const instructions = await memory.listScope({ agentId: "compass" }, { category: "instructions" });
```

## Standing notes in every run

`loopmemStandingNotes({ baseUrl, apiKey, agentId })` is a plugin that, before each prompt, reads
the current notes of the categories `instructions`, `index` and `reported` (or `categories`) in the
agent's scope and adds them to the run's context, one `## <category>` section each. A note a newer
one replaced is left out. The agent declares the plugin and writes no memory code:

```ts
const agent = await Agent.create({
  model,
  plugins: [loopmemStandingNotes({ baseUrl, apiKey, agentId: "compass" })],
});
```

When LoopMem cannot be read, the run fails with the adapter's error instead of running without its
instructions.

## Memory for dreaming

`loopmemDreamingMemory(adapter, { agentId, category })` is the `memory` of `loopzero-agents/dreaming`'s
`createDreaming`, kept in the agent's scope under `category` (default `notes`). With
`replaceObsolete: true` on the dreaming, a note a newer one replaced is forgotten in LoopMem and
stops being listed, and the newer one stays.

## Errors

Every failure is a `MemoryAdapterError` with `adapterId: "loopmem"`. The code is `auth_failed` for
401 and 403, `not_found` for 404, `rate_limited` for 429, `invalid_input` for 400 and 422, and
`network` for a 5xx, a timeout or a request that got no answer. The message carries the status and
LoopMem's own error code and text. It never carries the key.

## Testing against a server

`tests/live.test.ts` runs when `LOOPMEM_LIVE_URL` names a running server, with
`LOOPMEM_LIVE_API_KEY` when the server has a key. It stores a fact, recalls it as its user, checks
that another user does not get it, and forgets it. `tests/live-scoped.test.ts` stores an agent's
note and checks that a new adapter lists it for that agent and category only, and that a forgotten
note is no longer listed; it needs no working language model on the server.
