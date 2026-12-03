import { AuthenticationError } from "./errors.js";
import {
  FIXTURE_MODELS,
  FIXTURE_PROVIDERS,
  FIXTURE_REPOSITORIES,
  FIXTURE_USER,
} from "./internal/catalog/fixtures.js";
import { listLocalModelsViaOpenAiCompat } from "./internal/catalog/local-models.js";
import { listRequestyModels } from "./internal/catalog/requesty-models.js";
import { resolveApiKey } from "./internal/env.js";
import { httpRequest } from "./internal/http.js";
import { resolveBaseUrlEnvOverride } from "./internal/llm/provider-base-url.js";
import { MEMORY_EMBEDDING_ADAPTERS } from "./internal/memory/adapters/catalog.js";
import {
  getCatalogCapabilities,
  type ProviderCapabilities,
} from "./internal/providers/catalog-loader.js";
import {
  discoverProviderPlugins,
  getProviderProfile,
  listProviders,
  registerBuiltins,
} from "./internal/providers/index.js";
import { isFixtureApiKey, shouldUseFixtureMode } from "./internal/runtime/fixtures/fixture-mode.js";
import type { SDKModel, SDKRepository, SDKUser } from "./types/loopzero.js";
import type { SDKProvider } from "./types/providers.js";

/**
 * Options shared by every `LoopZero.*` request.
 *
 * @public
 */
export interface LoopZeroRequestOptions {
  /** Override the `LOOPZERO_API_KEY` env var for this call. */
  apiKey?: string;
  /**
   * Target a specific provider for catalog reads. When set to a provider
   * with `authType: "none"` (e.g. `"ollama"`, `"lmstudio"`, `"llamacpp"`),
   * `LoopZero.models.list({ provider })` reads from the provider's local
   * `/v1/models` endpoint instead of the LoopScaleCloud catalog. ADR D184.
   * `"requesty"` reads Requesty's managed policies (`/v1/models/managed`), with prices, limits and
   * capability flags, sending `REQUESTY_API_KEY` when it is set.
   *
   * @public
   */
  provider?: string;
}

/**
 * Account-level and catalog reads. All methods accept an optional `apiKey`
 * and otherwise fall back to the `LOOPZERO_API_KEY` environment variable.
 *
 * @public
 */
export class LoopZero {
  private constructor() {
    // Static-only namespace.
  }

  /**
   * Return the user behind the current API key.
   *
   * @public
   */
  static me(options: LoopZeroRequestOptions = {}): Promise<SDKUser> {
    return executeCatalogRequest({
      apiKey: options.apiKey,
      fixture: FIXTURE_USER,
      path: "/v1/me",
    });
  }

  /**
   * Model catalog reads.
   *
   * @public
   */
  static readonly models: {
    list: (options?: LoopZeroRequestOptions) => Promise<SDKModel[]>;
    capabilities: (providerOrModelId: string) => ProviderCapabilities | undefined;
  } = {
    list: async (options = {}) => {
      // ADR D184: when `provider` targets an `authType: "none"` provider,
      // read locally instead of hitting LoopScaleCloud. Cloud catalog path is
      // unchanged when `provider` is undefined.
      if (options.provider !== undefined) {
        const localModels = await maybeListLocalModels(options.provider);
        if (localModels !== undefined) return localModels;
      }
      return executeCatalogRequest({
        apiKey: options.apiKey,
        fixture: FIXTURE_MODELS,
        path: "/v1/models",
      });
    },
    capabilities: (providerOrModelId: string) => {
      registerBuiltins();
      // Extract provider name from "provider/model" format
      const providerId = providerOrModelId.includes("/")
        ? (providerOrModelId.split("/")[0] ?? providerOrModelId)
        : providerOrModelId;
      return getCatalogCapabilities(providerId);
    },
  };

  /**
   * Connected GitHub repositories for the calling user's team. Cloud only.
   *
   * @public
   */
  static readonly repositories: {
    list: (options?: LoopZeroRequestOptions) => Promise<SDKRepository[]>;
  } = {
    list: (options = {}) =>
      executeCatalogRequest({
        apiKey: options.apiKey,
        fixture: FIXTURE_REPOSITORIES,
        path: "/v1/repositories",
      }),
  };

  /**
   * Provider catalog. Lists every provider known to the platform, including
   * plugin-registered ones, with capability and availability metadata.
   *
   * @public
   */
  static readonly providers: {
    list: (options?: LoopZeroRequestOptions) => Promise<SDKProvider[]>;
  } = {
    list: (options = {}) =>
      executeCatalogRequest({
        apiKey: options.apiKey,
        fixture: FIXTURE_PROVIDERS,
        path: "/v1/providers",
      }),
  };

  /**
   * Local introspection of bundled SDK assets (ADR D201). Unlike the
   * cloud-catalog `providers.list()` (which hits the LoopScaleCloud HTTP API),
   * `inspect.*` reads the SDK's own bundled registries — useful for
   * tooling (e.g. `loopzero-cli`'s `loopzero-sdk inspect`) that needs to know
   * what's available WITHOUT a network round-trip.
   *
   * @public
   */
  static readonly inspect: {
    builtinProviders: () => Array<{
      readonly name: string;
      readonly apiMode: string;
      readonly authType: string;
      readonly baseUrl: string;
      readonly aliases?: ReadonlyArray<string>;
      readonly envVars: ReadonlyArray<string>;
    }>;
    embeddingAdapters: () => Array<{
      readonly id: string;
      readonly transport: string;
      readonly defaultModel: string;
    }>;
  } = {
    builtinProviders: () => {
      registerBuiltins();
      return listProviders().map((p) => ({
        name: p.name,
        apiMode: p.apiMode,
        authType: p.authType,
        baseUrl: p.baseUrl,
        ...(p.aliases !== undefined ? { aliases: p.aliases } : {}),
        envVars: p.envVars,
      }));
    },
    embeddingAdapters: () =>
      Object.entries(MEMORY_EMBEDDING_ADAPTERS).map(([id, adapter]) => ({
        id,
        transport: adapter.transport,
        defaultModel: adapter.defaultModel,
      })),
  };

  // NOTE: `LoopZero.subscribe` is exported from `loopzero-sdk/subscription`
  // sub-path entry instead of the main `LoopZero` static class to avoid
  // pulling the subscription module into the main `index.ts` DTS bundle
  // (which trips on the pre-existing `types/agent.ts ↔ fork-agent.ts` cycle
  // — same pattern as `path-safety` per ADR D425/D429 + see tsup.config.ts
  // header comment). Consumers import via:
  //   `import { subscribe } from "loopzero-sdk/subscription"`
  // The function shape mirrors a hypothetical `LoopZero.subscribe(name, input, opts)`
  // and may be promoted onto LoopZero once the agent.ts cycle is broken.
}

/**
 * ADR D184: when caller passed `{ provider }` targeting a profile with
 * `authType: "none"`, fetch from the local provider's `/v1/models`.
 * Returns `undefined` when the provider does not exist OR has auth —
 * caller falls back to the cloud catalog path.
 */
async function maybeListLocalModels(providerName: string): Promise<SDKModel[] | undefined> {
  registerBuiltins();
  // M47 review F2 — this async entrypoint resolves provider profiles, so plugin discovery must run
  // here too (the sync surfaces `models.capabilities()` / `inspect.builtinProviders()` intentionally
  // remain builtins-only — they cannot await; documented limitation).
  await discoverProviderPlugins();
  const profile = getProviderProfile(providerName);
  if (profile === undefined) return undefined;
  if (profile.name === "requesty" && profile.modelsUrl !== undefined) {
    // Requesty documents its managed-policy list as public, so the key is optional here.
    const apiKey = profile.envVars.map((name) => process.env[name]).find((v) => v !== undefined);
    return listRequestyModels(profile.modelsUrl, apiKey);
  }
  if (profile.authType !== "none") return undefined;
  const baseUrl = resolveLocalProviderBaseUrl(profile.name, profile.baseUrl);
  return listLocalModelsViaOpenAiCompat(baseUrl);
}

function resolveLocalProviderBaseUrl(providerName: string, fallback: string): string {
  // The server the router sends this provider's turns to (router.ts selectTransport): ollama's
  // native branch reads OLLAMA_HOST, every other keyless profile its documented variable.
  if (providerName === "ollama") return process.env.OLLAMA_HOST ?? fallback;
  return resolveBaseUrlEnvOverride(providerName) ?? fallback;
}

interface CatalogRequest<T> {
  apiKey: string | undefined;
  fixture: T;
  path: string;
}

async function executeCatalogRequest<T>(request: CatalogRequest<T>): Promise<T> {
  const apiKey = resolveApiKey(request.apiKey);
  if (apiKey === undefined) {
    throw new AuthenticationError("Missing API key", { code: "missing_api_key" });
  }

  if (shouldUseFixtureMode(apiKey)) {
    return request.fixture;
  }

  // Fixture-mode is off — either an explicit base URL is set (real HTTP)
  // or a non-fixture key is being used without a backend reachable.
  if (!isFixtureApiKey(apiKey) && process.env.LOOPZERO_API_BASE_URL === undefined) {
    throw new AuthenticationError("Invalid API key", { code: "authentication_error" });
  }

  return httpRequest<T>(request.path, { apiKey });
}
