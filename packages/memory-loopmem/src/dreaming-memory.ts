import { MemoryAdapterError } from "loopzero-sdk";

import type { LoopMemAdapter } from "./adapter.js";

/**
 * The memory `loopzero-agents/dreaming` reads and rewrites, in the shape of its `DreamingMemory`.
 *
 * @public
 */
export interface LoopMemDreamingMemory {
  list(): Promise<ReadonlyArray<{ readonly id: string; readonly text: string }>>;
  add(text: string): Promise<string>;
  remove(id: string): Promise<boolean>;
}

/**
 * Keep the memories a dream consolidates in an agent's LoopMem scope, under one category
 * (default `notes`), so they reach every run and survive the process. Pass it as the `memory` of
 * `createDreaming`. A note the dream removes, because a newer one replaced it, is forgotten in
 * LoopMem and stops being listed; the newer one stays.
 *
 * @public
 */
export function loopmemDreamingMemory(
  adapter: LoopMemAdapter,
  opts: { readonly agentId: string; readonly category?: string },
): LoopMemDreamingMemory {
  const scope = { agentId: opts.agentId };
  const category = opts.category ?? "notes";
  return {
    async list() {
      const notes = await adapter.listScope(scope, { category });
      return notes.map((note) => ({ id: note.id, text: note.text }));
    },
    async add(text) {
      const [stored] = await adapter.remember(scope, text, { category });
      if (stored === undefined) {
        throw new MemoryAdapterError("add: LoopMem stored nothing for the note", {
          adapterId: "loopmem",
          code: "unknown",
        });
      }
      return stored.id;
    },
    async remove(id) {
      try {
        await adapter.forget(id);
        return true;
      } catch (error) {
        if (error instanceof MemoryAdapterError && error.code === "not_found") return false;
        throw error;
      }
    },
  };
}
