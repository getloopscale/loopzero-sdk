/**
 * `@getloopscale/loopzero-memory-honcho` — Honcho memory adapter for @getloopscale/loopzero-sdk.
 *
 * @public
 */

import type { Plugin } from "@getloopscale/loopzero-sdk";
import { definePlugin } from "@getloopscale/loopzero-sdk";

import { HonchoAdapter, type HonchoAdapterOptions } from "./adapter.js";

export type { HonchoAdapterOptions } from "./adapter.js";

/**
 * Build a `Plugin { kind: "memory" }` ready to pass to
 * `Agent.create({ plugins: [...] })`.
 *
 * @public
 */
export function honchoMemory(options: HonchoAdapterOptions): Plugin {
  return definePlugin({
    name: "@getloopscale/loopzero-memory-honcho",
    version: "0.1.0",
    kind: "memory",
    createProvider: () => new HonchoAdapter(options),
  });
}
