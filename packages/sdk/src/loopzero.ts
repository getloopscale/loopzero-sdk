import { ConfigurationError } from "./errors.js";
import type { SDKProvider } from "./types/providers.js";
import type { SDKModel, SDKRepository, SDKUser } from "./types/loopzero.js";

const NOT_IMPLEMENTED = "Not implemented yet — see CHANGELOG.md and docs.md";

/**
 * Options shared by every `LoopZero.*` request.
 *
 * @public
 */
export interface LoopZeroRequestOptions {
  /** Override the `LOOPZERO_API_KEY` env var for this call. */
  apiKey?: string;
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
  static me(_options?: LoopZeroRequestOptions): Promise<SDKUser> {
    return Promise.reject(new ConfigurationError(`LoopZero.me: ${NOT_IMPLEMENTED}`));
  }

  /**
   * Model catalog reads.
   *
   * @public
   */
  static readonly models: {
    list: (options?: LoopZeroRequestOptions) => Promise<SDKModel[]>;
  } = {
    list: (_options) =>
      Promise.reject(new ConfigurationError(`LoopZero.models.list: ${NOT_IMPLEMENTED}`)),
  };

  /**
   * Connected GitHub repositories for the calling user's team. Cloud only.
   *
   * @public
   */
  static readonly repositories: {
    list: (options?: LoopZeroRequestOptions) => Promise<SDKRepository[]>;
  } = {
    list: (_options) =>
      Promise.reject(new ConfigurationError(`LoopZero.repositories.list: ${NOT_IMPLEMENTED}`)),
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
    list: (_options) =>
      Promise.reject(new ConfigurationError(`LoopZero.providers.list: ${NOT_IMPLEMENTED}`)),
  };
}
