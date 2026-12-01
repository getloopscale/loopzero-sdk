import type { ProviderProfile } from "../types.js";

/**
 * oMLX: a local server for MLX models on Apple Silicon, with an OpenAI-compatible API.
 *
 * Sources, read 2026-12-01:
 * - https://github.com/jundot/omlx README (commit 46ffb230, 2026-12-01): clients connect to
 *   `http://localhost:8000/v1`; `POST /v1/chat/completions` streams and `GET /v1/models` lists the
 *   models the server loaded; `omlx serve --api-key <key>` turns on Bearer authentication, and the
 *   README's own example sends `Authorization: Bearer $OMLX_API_KEY`.
 * - OpenClaw `docs/providers/omlx.md` and `extensions/omlx/defaults.ts` (commit 6410ff2f,
 *   2026-12-01): `OMLX_API_KEY` for an authenticated server, no key for a local one.
 *
 * Like LM Studio, `authType` is `"none"`: `OMLX_API_KEY` is sent when set, and the placeholder bearer
 * `omlx` otherwise. `OMLX_HOST` points it at another machine (`http://mac-studio.local:8000`); the
 * base URL is host-only so the router appends `/v1/chat/completions`, as it does for LM Studio.
 *
 * There is no default model: oMLX serves whatever is in its model directory, under the directory
 * name or an alias, so take the id from `GET /v1/models` (`omlx/<id>`).
 *
 * @internal
 */
export const OMLX: ProviderProfile = {
  name: "omlx",
  displayName: "oMLX",
  apiMode: "chat_completions",
  envVars: ["OMLX_API_KEY"],
  authType: "none",
  baseUrl: "http://localhost:8000",
  modelsUrl: "http://localhost:8000/v1/models",
  hostname: "localhost",
  fallbackModels: [],
};
