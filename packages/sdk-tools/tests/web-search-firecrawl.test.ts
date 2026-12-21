import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { isFirecrawlApiError } from "../src/firecrawl.js";
import { createWebSearchTool } from "../src/web-search.js";
import { createFirecrawlWebSearchAdapter } from "../src/web-search-adapters.js";
import { textHandler } from "./text-handler.js";

const KEY = "fc-test-key";

/** A stub `fetch` that records each request and answers with a canned status and JSON body. */
function stubFetch(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = async (url: string, reqInit?: RequestInit): Promise<Response> => {
    calls.push({ url, init: reqInit });
    return new Response(JSON.stringify(body), {
      status: init.status ?? 200,
      headers: { "content-type": "application/json", ...init.headers },
    });
  };
  return { fetchImpl, calls };
}

const SAMPLE = {
  success: true,
  data: {
    web: [{ title: "T1", url: "https://a.example", description: "snippet one" }],
  },
  creditsUsed: 2,
};

async function rejection(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    () => {
      throw new Error("expected a rejection");
    },
    (err: unknown) => err as Error,
  );
}

let savedKey: string | undefined;
beforeEach(() => {
  savedKey = process.env.FIRECRAWL_API_KEY;
  delete process.env.FIRECRAWL_API_KEY;
});
afterEach(() => {
  if (savedKey === undefined) delete process.env.FIRECRAWL_API_KEY;
  else process.env.FIRECRAWL_API_KEY = savedKey;
});

describe("createFirecrawlWebSearchAdapter request and mapping", () => {
  it("posts the query and the result limit to the v2 search endpoint with a bearer key", async () => {
    const { fetchImpl, calls } = stubFetch(SAMPLE);

    await createFirecrawlWebSearchAdapter({ apiKey: KEY, fetchImpl })("cats", 3);

    const call = calls[0];
    expect(call?.url).toBe("https://api.firecrawl.dev/v2/search");
    expect(call?.init?.method).toBe("POST");
    const headers = call?.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(call?.init?.body))).toEqual({ query: "cats", limit: 3 });
  });

  it("maps description to snippet", async () => {
    const { fetchImpl } = stubFetch(SAMPLE);

    const results = await createFirecrawlWebSearchAdapter({ apiKey: KEY, fetchImpl })("q", 5);

    expect(results).toEqual([{ title: "T1", url: "https://a.example", snippet: "snippet one" }]);
  });

  it("slices to max results and coerces missing fields to empty strings", async () => {
    const { fetchImpl } = stubFetch({
      success: true,
      data: { web: [{ url: "https://x" }, { url: "https://y" }, { url: "https://z" }] },
    });

    const results = await createFirecrawlWebSearchAdapter({ apiKey: KEY, fetchImpl })("q", 2);

    expect(results).toEqual([
      { title: "", url: "https://x", snippet: "" },
      { title: "", url: "https://y", snippet: "" },
    ]);
  });

  it("maps a body without web results to an empty list", async () => {
    for (const body of [{ success: true }, { success: true, data: {} }, { data: { web: "x" } }]) {
      const { fetchImpl } = stubFetch(body);

      const results = await createFirecrawlWebSearchAdapter({ apiKey: KEY, fetchImpl })("q", 5);

      expect(results).toEqual([]);
    }
  });

  it("sends requests to a self-hosted base URL", async () => {
    const { fetchImpl, calls } = stubFetch(SAMPLE);

    await createFirecrawlWebSearchAdapter({
      apiKey: KEY,
      fetchImpl,
      baseUrl: "https://firecrawl.internal.example/v2/",
    })("q", 1);

    expect(calls[0]?.url).toBe("https://firecrawl.internal.example/v2/search");
  });
});

describe("createFirecrawlWebSearchAdapter key", () => {
  it("reads the key from FIRECRAWL_API_KEY", async () => {
    process.env.FIRECRAWL_API_KEY = "from-env";
    const { fetchImpl, calls } = stubFetch(SAMPLE);

    await createFirecrawlWebSearchAdapter({ fetchImpl })("q", 1);

    const headers = calls[0]?.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer from-env");
  });

  it("throws no_api_key at creation when no key is available", () => {
    let err: unknown;
    try {
      createFirecrawlWebSearchAdapter({});
    } catch (e) {
      err = e;
    }

    expect((err as Error).message).toMatch(/FIRECRAWL_API_KEY/);
    expect((err as { code?: string }).code).toBe("no_api_key");
  });

  it("refuses a base URL that is not http or https", () => {
    expect(() =>
      createFirecrawlWebSearchAdapter({ apiKey: KEY, baseUrl: "file:///tmp/firecrawl" }),
    ).toThrow(/baseUrl/);
  });
});

describe("createFirecrawlWebSearchAdapter failures", () => {
  const cases = [
    { status: 401, code: "unauthorized", hint: /FIRECRAWL_API_KEY/ },
    { status: 402, code: "payment_required", hint: /credits/ },
    { status: 429, code: "rate_limited", hint: /rate limited/ },
    { status: 500, code: "server_error", hint: /server error/ },
    { status: 503, code: "server_error", hint: /server error/ },
    { status: 400, code: "request_failed", hint: /rejected/ },
  ] as const;

  for (const { status, code, hint } of cases) {
    it(`rejects HTTP ${status} with a typed ${code} error that does not carry the key`, async () => {
      const { fetchImpl } = stubFetch({ success: false, error: "upstream says no" }, { status });
      const adapter = createFirecrawlWebSearchAdapter({ apiKey: KEY, fetchImpl });

      const err = await rejection(adapter("q", 5));

      expect(isFirecrawlApiError(err)).toBe(true);
      expect(err).toMatchObject({ code, status, operation: "search" });
      expect(err.message).toContain(`firecrawl_search_failed: HTTP ${status}`);
      expect(err.message).toMatch(hint);
      expect(err.message).toContain("upstream says no");
      expect(err.message).not.toContain(KEY);
    });
  }

  it("carries Retry-After on a 429 and does not retry", async () => {
    const { fetchImpl, calls } = stubFetch(
      { error: "slow down" },
      {
        status: 429,
        headers: { "retry-after": "30" },
      },
    );

    const err = await rejection(
      createFirecrawlWebSearchAdapter({ apiKey: KEY, fetchImpl })("q", 1),
    );

    expect(err).toMatchObject({ code: "rate_limited", retryAfterSeconds: 30 });
    expect(err.message).toContain("retry after 30 s");
    expect(calls).toHaveLength(1);
  });

  it("redacts the key when the upstream error text echoes it", async () => {
    const { fetchImpl } = stubFetch({ error: `bad token ${KEY}` }, { status: 401 });

    const err = await rejection(
      createFirecrawlWebSearchAdapter({ apiKey: KEY, fetchImpl })("q", 1),
    );

    expect(err.message).not.toContain(KEY);
    expect(err.message).toContain("[redacted]");
  });

  it("rejects a 200 answer that reports success false", async () => {
    const { fetchImpl } = stubFetch({ success: false, error: "query too long" });

    const err = await rejection(
      createFirecrawlWebSearchAdapter({ apiKey: KEY, fetchImpl })("q", 1),
    );

    expect(err).toMatchObject({ code: "request_failed" });
    expect(err.message).toContain("query too long");
  });

  it("rejects a body that is not JSON as invalid_response", async () => {
    const fetchImpl = async () => new Response("<html>gateway</html>", { status: 200 });

    const err = await rejection(
      createFirecrawlWebSearchAdapter({ apiKey: KEY, fetchImpl })("q", 1),
    );

    expect(err).toMatchObject({ code: "invalid_response" });
  });

  it("rejects a network failure as fetch_failed", async () => {
    const fetchImpl = async (): Promise<Response> => {
      throw new TypeError("getaddrinfo ENOTFOUND api.firecrawl.dev");
    };

    const err = await rejection(
      createFirecrawlWebSearchAdapter({ apiKey: KEY, fetchImpl })("q", 1),
    );

    expect(err).toMatchObject({ code: "fetch_failed" });
    expect(err.message).toContain("ENOTFOUND");
  });

  it("rejects with timeout when Firecrawl does not answer in time", async () => {
    const fetchImpl = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });

    const err = await rejection(
      createFirecrawlWebSearchAdapter({ apiKey: KEY, fetchImpl, timeoutMs: 20 })("q", 1),
    );

    expect(err).toMatchObject({ code: "timeout" });
  });

  it("fills createWebSearchTool and reports search_failed with the typed message", async () => {
    const { fetchImpl } = stubFetch({ error: "no credits" }, { status: 402 });
    const tool = createWebSearchTool({
      search: createFirecrawlWebSearchAdapter({ apiKey: KEY, fetchImpl }),
    });

    const parsed = JSON.parse(await textHandler(tool)({ query: "q" }));

    expect(parsed.ok).toBe(false);
    expect(parsed.error).toBe("search_failed");
    expect(parsed.message).toContain("HTTP 402");
  });
});
