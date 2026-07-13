import { Plugin } from "@getloopscale/loopzero-sdk";

import { HonchoAdapter, type HonchoAdapterOptions } from "./adapter.js";

export type { HonchoAdapterOptions } from "./adapter.js";

/**
 * Build a `Plugin { kind: "memory" }` ready to pass to
 * `Agent.create({ plugins: [...] })`.
 *
 * @public
 */
export function honchoMemory(options: HonchoAdapterOptions): Plugin {
  return Plugin.create({
    name: "@getloopscale/loopzero-memory-honcho",
    version: "0.1.0",
    kind: "memory",
    createProvider: () => new HonchoAdapter(options),
  });
}
