/**
 * Owner: `internal/catalog/` (2 of 3 importers). Derived from the import graph, not declared —
 * `tests/lint/types-name-their-owner.test.ts` re-derives it.
 *
 * Account-level user info returned by `LoopZero.me()`.
 *
 * @public
 */
export interface SDKUser {
  apiKeyName: string;
  userEmail?: string;
  createdAt: string;
}

/**
 * Per-model parameter definition discovered from `LoopZero.models.list()`.
 *
 * @public
 */
export interface ModelParameterDefinition {
  id: string;
  displayName?: string;
  values: Array<{ value: string; displayName?: string }>;
}

/**
 * Preset variant for a model — pre-filled parameter combinations.
 *
 * @public
 */
export interface ModelVariant {
  params: Array<{ id: string; value: string }>;
  displayName: string;
  description?: string;
  isDefault?: boolean;
}

/**
 * Single model entry in the catalog.
 *
 * @public
 */
export interface ModelListItem {
  id: string;
  /** Short, plain-text model name. Mirrors `displayName` for typical SDKs. */
  name?: string;
  displayName: string;
  description?: string;
  parameters?: ModelParameterDefinition[];
  variants?: ModelVariant[];
  // The fields below are filled only by a source that publishes them (Requesty's managed policies
  // do). Each is absent when the source did not give a valid value: absent means unknown, never 0.
  /** Largest prompt plus completion, in tokens. */
  contextWindow?: number;
  /** Largest completion, in tokens. */
  maxOutputTokens?: number;
  /** Prices in USD per 1 million tokens, one key per bucket the source priced. */
  costPerMillionTokens?: ModelListCost;
  /** Whether the model can reason before it answers. */
  supportsReasoning?: boolean;
  /** Whether the model accepts image input. */
  supportsVision?: boolean;
  /** Whether the model can call tools. */
  supportsToolCalling?: boolean;
}

/**
 * Prices of one listed model, in USD per 1 million tokens. A bucket the source did not price is
 * absent, so a caller that needs a number decides on its own what an unknown price means.
 *
 * @public
 */
export interface ModelListCost {
  input?: number;
  output?: number;
  /** Reading a cached prompt token. */
  cacheRead?: number;
  /** Writing a prompt token to the cache. */
  cacheWrite?: number;
}

/**
 * Alias of {@link ModelListItem}, used where a model comes back from the LoopZero platform rather
 * than from a catalog listing.
 *
 * It is the SAME type, not a narrowed one — the alias exists so platform-facing signatures read in
 * platform vocabulary alongside `SDKRepository` and `SDKUser`, and a value of either name is
 * assignable to the other.
 *
 * @public
 */
export type SDKModel = ModelListItem;

/**
 * GitHub repository connected to the team. Cloud-only.
 *
 * @public
 */
export interface SDKRepository {
  url: string;
}
