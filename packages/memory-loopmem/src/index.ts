import { Plugin } from "loopzero-sdk";

import { LoopMemAdapter, type LoopMemAdapterOptions } from "./adapter.js";

export type {
  FetchLike,
  LoopMemAdapterOptions,
  LoopMemListOptions,
  LoopMemMemory,
  LoopMemRememberOptions,
  LoopMemScope,
} from "./adapter.js";
export { LoopMemAdapter, NOTHING_STORED } from "./adapter.js";
export { type LoopMemDreamingMemory, loopmemDreamingMemory } from "./dreaming-memory.js";
export { type LoopMemStandingNotesOptions, loopmemStandingNotes } from "./standing-notes.js";

/**
 * Wire a LoopMem server as the agent's long-term memory.
 *
 * ```ts
 * const agent = await Agent.create({
 *   model: { id: "openai/gpt-4o-mini" },
 *   plugins: [loopmemMemory({ baseUrl: "http://127.0.0.1:8080", apiKey: process.env.LOOPMEM_API_KEY })],
 * });
 * ```
 *
 * The adapter speaks LoopMem's REST API with `fetch`, so it needs a running server and no other
 * package. Memories are kept in LoopMem's user scope under `ctx.userId`, and a recall returns what
 * any session of that user wrote.
 *
 * A string handed to `write` is stored as it is. A list of turns goes through LoopMem's own
 * extraction, which may keep several facts or none.
 *
 * Errors are `MemoryAdapterError` with `adapterId: "loopmem"` and one of `auth_failed` (401, 403),
 * `not_found` (404), `rate_limited` (429), `invalid_input` (400, 422), `network` (5xx, a timeout or
 * a request that never got an answer) or `unknown`.
 *
 * @public
 */
export function loopmemMemory(options: LoopMemAdapterOptions): Plugin {
  return Plugin.create({
    name: "loopzero-memory-loopmem",
    version: "0.1.0",
    kind: "memory",
    createProvider: () => new LoopMemAdapter(options),
  });
}
