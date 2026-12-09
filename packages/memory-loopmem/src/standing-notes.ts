import { Plugin } from "loopzero-sdk";

import { LoopMemAdapter, type LoopMemAdapterOptions } from "./adapter.js";

/**
 * Where the standing notes are and which ones every run reads.
 *
 * @public
 */
export interface LoopMemStandingNotesOptions extends LoopMemAdapterOptions {
  /** The LoopMem agent scope the notes live in, such as the bot's handle. */
  readonly agentId: string;
  /** The categories read, in this order. Default `instructions`, `index`, `reported`. */
  readonly categories?: readonly string[];
  /** At most this many notes per category (default 50). */
  readonly limitPerCategory?: number;
}

const DEFAULT_CATEGORIES = ["instructions", "index", "reported"] as const;
const DEFAULT_LIMIT = 50;

/**
 * Put an agent's standing notes in the context of every run: before each prompt, the current
 * notes of each category in the agent's LoopMem scope are read and added, one section per
 * category. A note a newer one replaced is left out. The agent needs no memory code of its own:
 *
 * ```ts
 * const agent = await Agent.create({
 *   model,
 *   plugins: [loopmemStandingNotes({ baseUrl, apiKey, agentId: "compass" })],
 * });
 * ```
 *
 * When LoopMem cannot be read the run fails with the adapter's `MemoryAdapterError`, rather than
 * running without the instructions it was given.
 *
 * @public
 */
export function loopmemStandingNotes(options: LoopMemStandingNotesOptions): Plugin {
  const adapter = new LoopMemAdapter(options);
  const categories = options.categories ?? DEFAULT_CATEGORIES;
  const limit = options.limitPerCategory ?? DEFAULT_LIMIT;
  return Plugin.create({
    name: "loopzero-memory-loopmem-standing-notes",
    version: "0.1.0",
    kind: "general",
    register: (ctx) => {
      ctx.on("pre_user_send", async () => {
        const sections: string[] = [];
        for (const category of categories) {
          const notes = await adapter.listScope({ agentId: options.agentId }, { category, limit });
          if (notes.length === 0) continue;
          sections.push(`## ${category}\n${notes.map((n) => `- ${n.text}`).join("\n")}`);
        }
        return sections.length === 0 ? undefined : { recalledContext: sections.join("\n\n") };
      });
    },
  });
}
