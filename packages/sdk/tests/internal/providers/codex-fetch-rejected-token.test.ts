/**
 * The ChatGPT backend can revoke an access token before its stored expiry: a lapsed and renewed
 * subscription did, and every call then answered 401 "Your authentication token has expired" while
 * auth.json still dated the token days ahead. The time-based refresh never fired, so the app could
 * only fail. `codexFetch` must renew the rejected token once and retry, and when renewal fails it
 * must tell the user to sign in again.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuthenticationError } from "../../../src/errors.js";
import { writeCredential } from "../../../src/internal/auth/credential-store.js";
import { ensureFreshCredential } from "../../../src/internal/auth/oauth-engine.js";
import { codexFetch } from "../../../src/internal/providers/builtin/openai-chatgpt.js";

const TOKEN_URL = "https://auth.openai.com/oauth/token";
const CODEX_URL = "https://chatgpt.com/backend-api/codex/responses";
const DAY = 86_400_000;

let home: string;

function storeCredential(access: string, refresh?: string): void {
  writeCredential(
    {
      type: "oauth",
      provider: "openai",
      access,
      ...(refresh !== undefined ? { refresh } : {}),
      expires: Date.now() + 10 * DAY,
      account_id: "acct-1",
    },
    { home, dirName: ".", fileName: "auth.json" },
  );
}

function storedAccess(): string {
  return (JSON.parse(readFileSync(join(home, "auth.json"), "utf8")) as { access: string }).access;
}

const rejected = (): Response =>
  new Response(
    JSON.stringify({ detail: "Your authentication token has expired. Please try refreshing it." }),
    { status: 401, headers: { "content-type": "application/json" } },
  );

function bearerOf(init: RequestInit | undefined): string | null {
  return new Headers(init?.headers).get("authorization");
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "codex-401-"));
  vi.stubEnv("LOOPZERO_AUTH_HOME", home);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(home, { recursive: true, force: true });
});

describe("codexFetch when the backend rejects a token the store still dates as valid", () => {
  it("renews_the_token_once_persists_it_and_retries_the_request", async () => {
    storeCredential("REVOKED", "REFRESH-1");
    const calls: { url: string; bearer: string | null }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, bearer: bearerOf(init) });
        if (url === TOKEN_URL) {
          return new Response(
            JSON.stringify({ access_token: "FRESH", refresh_token: "REFRESH-2", expires_in: 3600 }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return bearerOf(init) === "Bearer FRESH" ? new Response("{}", { status: 200 }) : rejected();
      }),
    );

    const res = await codexFetch()(CODEX_URL, { method: "POST", body: '{"model":"m"}' });

    expect(res.status).toBe(200);
    expect(calls.map((c) => c.url)).toEqual([CODEX_URL, TOKEN_URL, CODEX_URL]);
    expect(calls[2]?.bearer).toBe("Bearer FRESH");
    expect(storedAccess()).toBe("FRESH");
  });

  it("throws_an_authentication_error_that_says_to_sign_in_again_when_renewal_is_refused", async () => {
    storeCredential("REVOKED", "REFRESH-1");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) =>
        String(input) === TOKEN_URL
          ? new Response(JSON.stringify({ error: "invalid_grant" }), {
              status: 400,
              headers: { "content-type": "application/json" },
            })
          : rejected(),
      ),
    );

    const call = codexFetch()(CODEX_URL, { method: "POST", body: "{}" });

    await expect(call).rejects.toBeInstanceOf(AuthenticationError);
    await expect(call).rejects.toMatchObject({ code: "oauth_sign_in_again" });
    await expect(call).rejects.toThrow(/sign in again/);
  });

  it("throws_the_same_error_when_the_renewed_token_is_rejected_too", async () => {
    storeCredential("REVOKED", "REFRESH-1");
    let backendCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        if (String(input) === TOKEN_URL) {
          return new Response(JSON.stringify({ access_token: "FRESH", expires_in: 3600 }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        backendCalls += 1;
        return rejected();
      }),
    );

    const call = codexFetch()(CODEX_URL, { method: "POST", body: "{}" });

    await expect(call).rejects.toMatchObject({ code: "oauth_sign_in_again" });
    expect(backendCalls).toBe(2);
  });

  it("passes_a_401_through_untouched_when_the_body_cannot_be_sent_twice", async () => {
    storeCredential("REVOKED", "REFRESH-1");
    const fetchMock = vi.fn(async () => rejected());
    vi.stubGlobal("fetch", fetchMock);
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("{}"));
        controller.close();
      },
    });

    const res = await codexFetch()(CODEX_URL, {
      method: "POST",
      body,
      duplex: "half",
    } as RequestInit);

    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(storedAccess()).toBe("REVOKED");
  });

  it("leaves_a_non_401_response_alone", async () => {
    storeCredential("VALID", "REFRESH-1");
    const fetchMock = vi.fn(async () => new Response("{}", { status: 429 }));
    vi.stubGlobal("fetch", fetchMock);

    const res = await codexFetch()(CODEX_URL, { method: "POST", body: "{}" });

    expect(res.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses_the_token_another_caller_already_renewed_without_a_network_call", async () => {
    storeCredential("ROTATED", "REFRESH-2");
    const fetchMock = vi.fn(async () => new Response("{}", { status: 500 }));

    const out = await ensureFreshCredential(
      {
        kind: "oauth",
        provider: "openai",
        apiKey: "REVOKED",
        source: "test",
        inferred: false,
        expiresAt: Date.now() + 10 * DAY,
      },
      {
        config: {
          provider: "openai",
          authorizeEndpoint: "https://auth.openai.com/oauth/authorize",
          tokenEndpoint: TOKEN_URL,
          clientId: "cid",
          scopes: [],
          redirectUri: "https://app.test/cb",
        },
        store: { home, dirName: ".", fileName: "auth.json" },
        rejectedAccess: "REVOKED",
      },
      { fetch: fetchMock, now: () => Date.now() },
    );

    expect(out.apiKey).toBe("ROTATED");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
