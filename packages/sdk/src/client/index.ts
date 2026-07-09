/**
 * Client sub-path barrel (T20.2, ADR D454).
 * Exported via `@getloopscale/loopzero-sdk/client`.
 * @public
 * @deprecated since 2.x — the `@getloopscale/loopzero-sdk/client` sub-path consumes a legacy
 * server-adapter HTTP contract (`/agent/send`, `/agent/stream`) that the
 * ecosystem no longer produces. Use the `Agent` façade (`@getloopscale/loopzero-sdk`) for
 * in-process runs, or the framework's `POST /api/agents/<name>` typed client for
 * HTTP. This sub-path will be removed in the next major.
 */

export { LoopZeroClient } from "./loopzero-client.js";
export type { ClientOptions, SendResponse, StreamEvent } from "./types.js";
