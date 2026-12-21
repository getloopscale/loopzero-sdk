/**
 * M43 — the ChatGPT "Codex" backend as a first-class builtin `ProviderProfile`. Migrated from the
 * agent-builder M40 workaround; the SDK now owns the provider, so a consumer only selects
 * `openai-chatgpt/<model>` and logs in — ZERO provider logic in the consumer.
 *
 * The provider-auth model (see the codex-provider-in-sdk blueprint):
 * - static profile + a `transform.fetch` that resolves the LIVE credential per HTTP request (fresh Bearer +
 *   dynamic `ChatGPT-Account-Id`), so a mid-turn expiry refreshes transparently with NO agent rebuild;
 * - the protocol values (endpoint, models, oauth config, `originator` header) are SDK-owned constants.
 *
 * Internal module, not part of the public API.
 */

import { homedir } from "node:os";

import { AuthenticationError } from "../../../errors.js";
import { readStoredOAuth } from "../../auth/credential-store.js";
import { resolveCredential } from "../../auth/resolve-credential.js";
import type {
  CredentialStoreConfig,
  OAuthProviderConfig,
  ResolvedCredential,
} from "../../auth/types.js";
import type { ProviderProfile } from "../types.js";

/**
 * The SDK-owned ambient credential store the transform reads. Defaults to `~/.loopzero/auth.json`. A consumer
 * points it at its existing store dir via the DEDICATED `LOOPZERO_AUTH_HOME` env var (NOT `LOOPZERO_HOME` — that
 * is the SDK's whole home directory for personality/credential-pool/profiles; overloading it would redirect
 * the entire runtime). The SDK's ambient credential service.
 */
const DEFAULT_STORE: CredentialStoreConfig = {
  home: homedir(),
  dirName: ".loopzero",
  fileName: "auth.json",
  homeEnvVar: "LOOPZERO_AUTH_HOME",
};

/**
 * The OpenAI OAuth config the transform resolves + refreshes against. `provider: "openai"` is the STORE
 * provider (what `/login` persists), deliberately distinct from this profile's routing name `openai-chatgpt`
 * — the two-namespace split separates the integration id from the routed provider. Endpoints/clientId/scopes
 * are OpenAI's published OAuth values.
 */
const OPENAI_OAUTH_CONFIG: OAuthProviderConfig = {
  provider: "openai",
  authorizeEndpoint: "https://auth.openai.com/oauth/authorize",
  tokenEndpoint: "https://auth.openai.com/oauth/token",
  clientId: "app_EMoamEEZ73f0CkXaXp7hrann",
  scopes: ["openid", "profile", "email", "offline_access"],
  redirectUri: "https://auth.openai.com/deviceauth/callback",
};

/**
 * The ChatGPT subscription's Codex backend. `codexFetch` signs requests to `${CHATGPT_CODEX_BASE_URL}/responses`
 * (and any other path under it) with the stored, refreshed credential.
 */
export const CHATGPT_CODEX_BASE_URL = "https://chatgpt.com/backend-api/codex";

/** The command that signs a user in to the ChatGPT subscription, named in every sign-in error. */
const SIGN_IN_HINT = 'run the OpenAI device login (e.g. "/login openai")';

/** Resolve the stored credential, refreshed when it expired or when the backend rejected `rejectedAccess`. */
async function resolveCodexCredential(
  env: Record<string, string | undefined>,
  rejectedAccess?: string,
): Promise<ResolvedCredential> {
  const resolved = await resolveCredential({
    provider: "openai",
    store: DEFAULT_STORE,
    oauth: OPENAI_OAUTH_CONFIG,
    env,
    ...(rejectedAccess !== undefined ? { rejectedAccess } : {}),
  });
  if (resolved === undefined) {
    // AuthenticationError, not a bare Error. `isTransientError` is
    // `err instanceof LoopZeroAgentError && err.isRetryable`, so a bare Error here is permanently
    // non-retryable AND invisible to a consumer branching on `instanceof AuthenticationError` —
    // which is what a caller does when a login has expired. router.ts:378 already throws typed for
    // the same missing-OAuth-credential condition.
    throw new AuthenticationError(
      `openai-chatgpt: no ChatGPT credential found — ${SIGN_IN_HINT} first.`,
      { code: "missing_credential" },
    );
  }
  return resolved;
}

function signedRequest(
  resolved: ResolvedCredential,
  env: Record<string, string | undefined>,
  init: Parameters<typeof fetch>[1],
): RequestInit {
  const accountId = readStoredOAuth(DEFAULT_STORE, env)?.account_id;
  const headers = new Headers(init?.headers);
  headers.set("authorization", `Bearer ${resolved.apiKey}`);
  if (accountId !== undefined) headers.set("ChatGPT-Account-Id", accountId);
  return { ...init, headers };
}

/** The sign-in was rejected and renewing it did not help: only a new sign-in can. */
function signInAgain(detail: string, cause?: unknown): AuthenticationError {
  return new AuthenticationError(
    `openai-chatgpt: the ChatGPT backend rejected the stored sign-in and ${detail}; sign in again: ${SIGN_IN_HINT}.`,
    { code: "oauth_sign_in_again", ...(cause !== undefined ? { cause } : {}) },
  );
}

/**
 * Build the per-request fetch: resolve a FRESH (refreshed) Bearer + the LIVE account-id from the ambient
 * store, and inject them as headers. Re-resolves on EVERY call → mid-turn refresh with no rebuild. A
 * `Headers` object is used so `authorization` is set case-insensitively (never doubled). If no credential is
 * logged in, throw a clear error rather than putting the router's `__oauth_lazy_token__` placeholder on the
 * wire (fail-closed — missing-credential semantics).
 *
 * The backend can revoke a token before the expiry the store holds (a lapsed and renewed subscription
 * does). On a 401 to an OAuth token the request is signed again once, with a token renewed through the
 * refresh token, and sent again. When the renewal fails or the renewed token is rejected too, it throws
 * `AuthenticationError` with code `oauth_sign_in_again`. A body that can be read only once (a stream)
 * cannot be sent twice, so that 401 is returned as it came.
 */
export function codexFetch(): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const env = process.env as Record<string, string | undefined>;
    const resolved = await resolveCodexCredential(env);
    const first = await fetch(input, signedRequest(resolved, env, init));
    if (first.status !== 401 || resolved.kind !== "oauth" || init?.body instanceof ReadableStream) {
      return first;
    }
    await first.body?.cancel();
    let renewed: ResolvedCredential;
    try {
      renewed = await resolveCodexCredential(env, resolved.apiKey);
    } catch (cause) {
      throw signInAgain("renewing it failed", cause);
    }
    const second = await fetch(input, signedRequest(renewed, env, init));
    if (second.status === 401) {
      await second.body?.cancel();
      throw signInAgain("rejected the renewed one too");
    }
    return second;
  }) as typeof fetch;
}

export const OPENAI_CHATGPT: ProviderProfile = {
  name: "openai-chatgpt",
  apiMode: "responses_api",
  authType: "oauth_device_code",
  baseUrl: CHATGPT_CODEX_BASE_URL,
  envVars: [],
  // getloopscale/loopzero-sdk#157 — the backend retires models: gpt-5.4, gpt-5.4-mini and gpt-5.5 now
  // answer `model_unavailable`. These are the listed models of `GET /models` on 2026-12-16, in the
  // backend's order, and each one finished a turn on a ChatGPT account that day. Any other id the
  // backend accepts still works when passed by hand.
  fallbackModels: [
    "openai-chatgpt/gpt-6.3-astra",
    "openai-chatgpt/gpt-6.2-astra",
    "openai-chatgpt/gpt-6.2-sol",
    "openai-chatgpt/gpt-6.1-terra",
    "openai-chatgpt/gpt-6.1-sol",
    "openai-chatgpt/gpt-6-astra",
    "openai-chatgpt/gpt-6-sol",
    "openai-chatgpt/gpt-6-luna",
    "openai-chatgpt/gpt-5.6-luna",
  ],
  // #165 — this shipped as `codex_cli_rs`, another vendor's client identifier. Claiming to be a different
  // vendor's client is a false statement of identity. Third-party clients send their OWN name against
  // this same endpoint, which also shows the route is not restricted to the official client.
  extraHeaders: { originator: "loopzero" },
  // getloopscale/loopzero-sdk#383 — carry the model's encrypted reasoning between the rounds of a turn.
  // On for THIS profile and no other because this is the endpoint the issue measured: OpenAI Codex
  // sends `include: ["reasoning.encrypted_content"]` with `reasoning.context: "all_turns"` to the
  // same backend, same model, on the same account, so acceptance is observed rather than assumed.
  // The issue's measurement — a third of our bytes, 2.8x our tokens — is what this closes together
  // with `prompt_cache_key`.
  encryptedReasoning: true,
  // getloopscale/loopzero-sdk#181 — without `reasoning.summary` the backend streams no reasoning, so a
  // run on this profile showed no thinking at any effort. Codex asks for `"auto"` on the same endpoint.
  reasoningSummaries: true,
  transform: {
    // Only `fetch` (async) can await the credential refresh; `headers` is sync and cannot.
    fetch: () => codexFetch(),
  },
};
