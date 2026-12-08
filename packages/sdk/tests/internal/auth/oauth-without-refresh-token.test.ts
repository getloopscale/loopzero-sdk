/**
 * OAuth credentials without a refresh token.
 *
 * RFC 6749 lets a token endpoint issue an access token alone (section 4.1.4: the refresh token is
 * OPTIONAL), and LinkedIn does so for apps outside its partner programme: a 60 day access token
 * and nothing to renew it with. Such a credential must still be storable with its expiry, and once
 * it expires the SDK must say "sign in again" instead of posting a refresh grant it cannot make.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";
import { readStoredOAuth, writeCredential } from "../../../src/internal/auth/credential-store.js";
import {
  ensureFreshCredential,
  exchangeCode,
  persistOAuthTokens,
} from "../../../src/internal/auth/oauth-engine.js";
import type {
  CredentialStoreConfig,
  OAuthProviderConfig,
  ResolvedCredential,
} from "../../../src/internal/auth/types.js";
import { AuthCallbackError } from "../../../src/server/auth/errors.js";

const NOW = 1_000_000_000_000;
const roots: string[] = [];

function newStore(): CredentialStoreConfig {
  const home = mkdtempSync(join(tmpdir(), "oauth-norefresh-"));
  roots.push(home);
  return { home, dirName: ".loopzero-auth", fileName: "auth.json" };
}

const linkedin: OAuthProviderConfig = {
  provider: "linkedin",
  authorizeEndpoint: "https://auth.test/authorize",
  tokenEndpoint: "https://auth.test/token",
  clientId: "cid-1",
  scopes: ["openid"],
  redirectUri: "https://app.test/cb",
};

const okJson = (body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

function resolved(expiresAt: number): ResolvedCredential {
  return {
    kind: "oauth",
    provider: "linkedin",
    apiKey: "ACCESS",
    source: "test",
    inferred: false,
    expiresAt,
  };
}

afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("an oauth credential with no refresh token", () => {
  it("is_written_and_read_back_with_its_expiry_and_account_id", () => {
    const store = newStore();
    writeCredential(
      { type: "oauth", provider: "linkedin", access: "a", expires: NOW + 60_000, account_id: "m" },
      store,
    );

    const back = readStoredOAuth(store);

    expect(back).toEqual({
      type: "oauth",
      provider: "linkedin",
      access: "a",
      expires: NOW + 60_000,
      account_id: "m",
    });
  });

  it("stores_an_empty_refresh_string_as_no_refresh_token", () => {
    // The issue's repro passes `refresh: ""`, the value a caller has when the provider sent none.
    const store = newStore();
    writeCredential(
      {
        type: "oauth",
        provider: "linkedin",
        access: "a",
        refresh: "",
        expires: 1,
        account_id: "m",
      },
      store,
    );

    const file = JSON.parse(readFileSync(join(store.home, store.dirName, store.fileName), "utf8"));
    expect(file).not.toHaveProperty("refresh");
    expect(readStoredOAuth(store)?.refresh).toBeUndefined();
  });

  it("reads_an_empty_refresh_string_in_a_file_as_no_refresh_token", () => {
    const store = newStore();
    const dir = join(store.home, store.dirName);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(dir, store.fileName),
      JSON.stringify({ type: "oauth", provider: "linkedin", access: "a", refresh: "", expires: 1 }),
      { mode: 0o600 },
    );

    expect(readStoredOAuth(store)?.refresh).toBeUndefined();
  });

  it("still_refuses_an_empty_access_token", () => {
    expect(() =>
      writeCredential({ type: "oauth", provider: "linkedin", access: "", expires: 1 }, newStore()),
    ).toThrow(/empty access token/);
  });

  it("is_persisted_from_a_token_response_that_has_no_refresh_token", async () => {
    const store = newStore();
    const tokens = await exchangeCode(
      linkedin,
      { code: "c", verifier: "v" },
      {
        now: () => NOW,
        fetch: (async () =>
          okJson({ access_token: "ACCESS", expires_in: 5_184_000 })) as unknown as typeof fetch,
      },
    );
    expect(tokens.refresh).toBeUndefined();

    persistOAuthTokens("linkedin", tokens, store);

    expect(readStoredOAuth(store)).toMatchObject({
      access: "ACCESS",
      expires: NOW + 5_184_000 * 1000,
    });
  });

  it("is_returned_as_is_while_it_is_still_valid", async () => {
    const store = newStore();
    writeCredential(
      { type: "oauth", provider: "linkedin", access: "ACCESS", expires: NOW + 3_600_000 },
      store,
    );
    const fetchSpy = vi.fn();

    const out = await ensureFreshCredential(
      resolved(NOW + 3_600_000),
      { config: linkedin, store },
      { now: () => NOW, fetch: fetchSpy as unknown as typeof fetch },
    );

    expect(out.apiKey).toBe("ACCESS");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("asks_to_sign_in_again_once_expired_without_calling_the_token_endpoint", async () => {
    const store = newStore();
    writeCredential({ type: "oauth", provider: "linkedin", access: "ACCESS", expires: NOW }, store);
    const fetchSpy = vi.fn();

    const error = await ensureFreshCredential(
      resolved(NOW),
      { config: linkedin, store },
      { now: () => NOW, fetch: fetchSpy as unknown as typeof fetch },
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(AuthCallbackError);
    expect((error as AuthCallbackError).code).toBe("oauth_refresh_token_missing");
    expect((error as Error).message).toMatch(/no refresh token.*sign in again/i);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("a refresh response that does not rotate the refresh token", () => {
  it("keeps_the_stored_refresh_token", async () => {
    // RFC 6749 section 6: the server MAY issue a new refresh token. When it does not, the one the
    // client holds stays valid and must not be lost.
    const store = newStore();
    writeCredential(
      { type: "oauth", provider: "linkedin", access: "OLD", refresh: "KEEP-ME", expires: NOW },
      store,
    );

    const out = await ensureFreshCredential(
      resolved(NOW),
      { config: linkedin, store },
      {
        now: () => NOW,
        fetch: (async () =>
          okJson({ access_token: "NEW", expires_in: 3600 })) as unknown as typeof fetch,
      },
    );

    expect(out.apiKey).toBe("NEW");
    expect(readStoredOAuth(store)).toMatchObject({ access: "NEW", refresh: "KEEP-ME" });
  });
});
