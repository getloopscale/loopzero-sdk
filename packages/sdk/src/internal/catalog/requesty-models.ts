/**
 * Requesty's managed policies as `SDKModel[]`, read by `LoopZero.models.list({ provider: "requesty" })`.
 *
 * Source: https://docs.requesty.ai/api-reference/endpoint/models-managed-list.md (read 2026-12-03).
 * `GET https://router.requesty.ai/v1/models/managed` answers `{ object: "list", data: Model[] }`;
 * each `id` is a policy Requesty routes, usable as the `model` of a request with no `policy/`
 * prefix. The page says the endpoint needs no authentication and is not scoped to an organisation,
 * so the key is sent when there is one and never required. Prices are USD per token.
 *
 * Which rows are skipped follows OpenClaw's `extensions/requesty/provider-models.ts`: anything that
 * is not an object with a non-blank string `id`, rows whose `api` is not `"chat"`, and repeats of an
 * id already listed (the first wins). Two choices differ from it on purpose:
 * - `@eu` policies are kept. OpenClaw drops them because its own model selector reads `@` as an
 *   auth profile; LoopZero gives `@` no meaning, and Requesty documents `claude-sonnet-5-5@eu` as a
 *   model id to use.
 * - A price, limit or flag the row does not give validly stays absent. OpenClaw writes `0` for a
 *   missing price and copies a static catalog's limits, which states facts Requesty never sent.
 *
 * Internal module, not part of the public API.
 */

import { UnknownAgentError } from "../../errors.js";
import type { ModelListCost, SDKModel } from "../../types/loopzero.js";
import { mapOpenAICompatibleError } from "../error-mappers/openai-compatible.js";
import { readErrorResponseBody } from "../http.js";
import { wrapTransportError } from "../llm/transport-error.js";
import { boundFetch } from "../runtime-fetch.js";

const PROVIDER_ID = "requesty";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A per-token USD price as USD per 1M tokens; `undefined` unless finite and non-negative. */
function perMillion(perToken: unknown): number | undefined {
  if (typeof perToken !== "number" || !Number.isFinite(perToken) || perToken < 0) return undefined;
  // 12 significant digits drop the binary noise of the multiplication (3.3e-6 * 1e6 is
  // 3.3000000000000003) and keep every digit Requesty publishes.
  return Number((perToken * 1_000_000).toPrecision(12));
}

function positiveInteger(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : undefined;
}

function costOf(row: Record<string, unknown>): ModelListCost | undefined {
  const cost: ModelListCost = {};
  const buckets: Array<[keyof ModelListCost, unknown]> = [
    ["input", row.input_price],
    ["output", row.output_price],
    ["cacheRead", row.cached_price],
    ["cacheWrite", row.caching_price],
  ];
  for (const [bucket, raw] of buckets) {
    const price = perMillion(raw);
    if (price !== undefined) cost[bucket] = price;
  }
  return Object.keys(cost).length > 0 ? cost : undefined;
}

function toModel(row: Record<string, unknown>, id: string): SDKModel {
  const model: SDKModel = { id, name: id, displayName: id };
  if (typeof row.description === "string" && row.description.length > 0) {
    model.description = row.description;
  }
  const contextWindow = positiveInteger(row.context_window);
  if (contextWindow !== undefined) model.contextWindow = contextWindow;
  const maxOutputTokens = positiveInteger(row.max_output_tokens);
  if (maxOutputTokens !== undefined) model.maxOutputTokens = maxOutputTokens;
  const cost = costOf(row);
  if (cost !== undefined) model.costPerMillionTokens = cost;
  if (typeof row.supports_reasoning === "boolean") model.supportsReasoning = row.supports_reasoning;
  if (typeof row.supports_vision === "boolean") model.supportsVision = row.supports_vision;
  if (typeof row.supports_tool_calling === "boolean") {
    model.supportsToolCalling = row.supports_tool_calling;
  }
  return model;
}

/** The chat rows of a managed-policies `data` array, as models, in Requesty's order. */
export function projectRequestyModels(rows: readonly unknown[]): SDKModel[] {
  const models: SDKModel[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    // A malformed row is skipped so one bad entry never hides the rest of the list.
    if (!isRecord(row) || typeof row.id !== "string" || row.api !== "chat") continue;
    const id = row.id.trim();
    if (id.length === 0 || seen.has(id)) continue;
    seen.add(id);
    models.push(toModel(row, id));
  }
  return models;
}

function invalidResponse(modelsUrl: string, detail: string, cause?: unknown): UnknownAgentError {
  return new UnknownAgentError(
    `requesty model list from ${modelsUrl} is not the documented shape: ${detail}`,
    {
      code: "requesty_models_invalid_response",
      ...(cause !== undefined ? { cause } : {}),
      metadata: { provider: PROVIDER_ID, endpoint: new URL(modelsUrl).pathname, code: "unknown" },
    },
  );
}

/**
 * Fetch `modelsUrl` (the profile's `/v1/models/managed`) and project it. Rejects with the typed
 * error `mapOpenAICompatibleError` gives a non-2xx status, a `NetworkError` when the request does
 * not reach Requesty, and `requesty_models_invalid_response` for a 2xx body that is not JSON or has
 * no `data` array.
 */
export async function listRequestyModels(
  modelsUrl: string,
  apiKey: string | undefined,
): Promise<SDKModel[]> {
  const endpoint = new URL(modelsUrl).pathname;
  const headers: Record<string, string> = { accept: "application/json" };
  if (apiKey !== undefined && apiKey.length > 0) headers.authorization = `Bearer ${apiKey}`;
  let response: Response;
  try {
    response = await boundFetch()(modelsUrl, { method: "GET", headers });
  } catch (cause) {
    throw wrapTransportError(cause, { providerId: PROVIDER_ID, endpoint });
  }
  if (!response.ok) {
    throw mapOpenAICompatibleError({
      providerId: PROVIDER_ID,
      status: response.status,
      body: await readErrorResponseBody(response),
      headers: response.headers,
      endpoint,
    });
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch (cause) {
    throw invalidResponse(modelsUrl, "the body is not JSON", cause);
  }
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw invalidResponse(modelsUrl, "it has no `data` array");
  }
  return projectRequestyModels(payload.data);
}
