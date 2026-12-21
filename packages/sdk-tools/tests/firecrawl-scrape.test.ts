import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createFirecrawlScrapeTool } from "../src/firecrawl.js";
import { textHandler } from "./text-handler.js";

const KEY = "fc-test-key";
const PUBLIC_IP = "93.184.216.34";

/** A DNS stub: every name resolves to the addresses given, nothing touches the network. */
function lookupTo(...addresses: string[]) {
  return async () => addresses.map((address) => ({ address }));
}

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

function scrapeBody(markdown: string) {
  return {
    success: true,
    data: {
      markdown,
      metadata: {
        title: "Example Page",
        sourceURL: "https://example.com/page",
        url: "https://example.com/final",
        statusCode: 200,
      },
    },
  };
}

type ScrapeInput = { url: string; only_main_content?: boolean; max_chars?: number };

function scrape(options: Parameters<typeof createFirecrawlScrapeTool>[0], input: ScrapeInput) {
  const tool = createFirecrawlScrapeTool(options);
  return textHandler<ScrapeInput>(tool)(input).then((text) => JSON.parse(text));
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

describe("createFirecrawlScrapeTool request and result", () => {
  it("asks Firecrawl for the main content as markdown and returns it with the page metadata", async () => {
    const { fetchImpl, calls } = stubFetch(scrapeBody("# Hello\n\nBody text."));

    const result = await scrape(
      { apiKey: KEY, fetchImpl, lookup: lookupTo(PUBLIC_IP) },
      { url: "https://example.com/page" },
    );

    expect(calls[0]?.url).toBe("https://api.firecrawl.dev/v2/scrape");
    expect(calls[0]?.init?.method).toBe("POST");
    expect((calls[0]?.init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      url: "https://example.com/page",
      formats: ["markdown"],
      onlyMainContent: true,
    });
    expect(result).toEqual({
      ok: true,
      url: "https://example.com/page",
      final_url: "https://example.com/final",
      title: "Example Page",
      status_code: 200,
      length: 19,
      truncated: false,
      content: "# Hello\n\nBody text.",
    });
  });

  it("asks for the whole page when the model turns main content off", async () => {
    const { fetchImpl, calls } = stubFetch(scrapeBody("all"));

    await scrape(
      { apiKey: KEY, fetchImpl, lookup: lookupTo(PUBLIC_IP) },
      { url: "https://example.com/", only_main_content: false },
    );

    expect(JSON.parse(String(calls[0]?.init?.body)).onlyMainContent).toBe(false);
  });

  it("truncates long markdown at maxChars with a marker naming both sizes", async () => {
    const { fetchImpl } = stubFetch(scrapeBody("x".repeat(500)));

    const result = await scrape(
      { apiKey: KEY, fetchImpl, lookup: lookupTo(PUBLIC_IP), maxChars: 100 },
      { url: "https://example.com/" },
    );

    expect(result.truncated).toBe(true);
    expect(result.length).toBe(500);
    expect(result.content.startsWith("x".repeat(100))).toBe(true);
    expect(result.content).toContain("[content truncated: showing the first 100 of 500 characters");
  });

  it("lets the model ask for fewer characters than the ceiling but never more", async () => {
    const { fetchImpl } = stubFetch(scrapeBody("y".repeat(500)));
    const options = { apiKey: KEY, fetchImpl, lookup: lookupTo(PUBLIC_IP), maxChars: 100 };

    const fewer = await scrape(options, { url: "https://example.com/", max_chars: 10 });
    const more = await scrape(options, { url: "https://example.com/", max_chars: 400 });

    expect(fewer.content).toContain("showing the first 10 of 500");
    expect(more.content).toContain("showing the first 100 of 500");
  });

  it("reports empty_content instead of an empty success when Firecrawl returns no markdown", async () => {
    const { fetchImpl } = stubFetch({ success: true, data: { metadata: { statusCode: 200 } } });

    const result = await scrape(
      { apiKey: KEY, fetchImpl, lookup: lookupTo(PUBLIC_IP) },
      { url: "https://example.com/" },
    );

    expect(result).toMatchObject({ ok: false, error: "empty_content", status_code: 200 });
  });

  it("refuses an invalid maxChars at creation", () => {
    expect(() => createFirecrawlScrapeTool({ apiKey: KEY, maxChars: 0 })).toThrow(/maxChars/);
  });

  it("throws no_api_key at creation without a key", () => {
    expect(() => createFirecrawlScrapeTool({})).toThrow(/FIRECRAWL_API_KEY/);
  });
});

describe("createFirecrawlScrapeTool URL protection", () => {
  const refused: Array<{ url: string; error: string; lookup?: string }> = [
    { url: "http://localhost:3000/admin", error: "ssrf_blocked", lookup: "127.0.0.1" },
    { url: "http://127.0.0.1/", error: "ssrf_blocked" },
    { url: "http://10.1.2.3/", error: "ssrf_blocked" },
    { url: "http://192.168.0.10/router", error: "ssrf_blocked" },
    { url: "http://172.16.5.4/", error: "ssrf_blocked" },
    { url: "http://169.254.169.254/latest/meta-data/", error: "ssrf_blocked" },
    { url: "http://[::1]/", error: "ssrf_blocked" },
    { url: "http://[fd00::1]/", error: "ssrf_blocked" },
    { url: "http://intranet.example/", error: "ssrf_blocked", lookup: "10.0.0.5" },
    { url: "file:///etc/passwd", error: "invalid_url" },
    { url: "ftp://example.com/file", error: "invalid_url" },
    { url: "javascript:alert(1)", error: "invalid_url" },
    { url: "https://user:pass@example.com/", error: "invalid_url" }, // trufflehog:ignore
    { url: "not a url", error: "invalid_url" },
  ];

  for (const { url, error, lookup } of refused) {
    it(`refuses ${url} with ${error} before calling Firecrawl`, async () => {
      const { fetchImpl, calls } = stubFetch(scrapeBody("never"));

      const result = await scrape(
        { apiKey: KEY, fetchImpl, lookup: lookupTo(lookup ?? PUBLIC_IP) },
        { url },
      );

      expect(result).toMatchObject({ ok: false, error });
      expect(calls).toHaveLength(0);
    });
  }

  it("refuses a host that does not resolve before calling Firecrawl", async () => {
    const { fetchImpl, calls } = stubFetch(scrapeBody("never"));
    const lookup = async (): Promise<Array<{ address: string }>> => {
      throw Object.assign(new Error("getaddrinfo ENOTFOUND nowhere.invalid"), {
        code: "ENOTFOUND",
      });
    };

    const result = await scrape(
      { apiKey: KEY, fetchImpl, lookup },
      { url: "https://nowhere.invalid/" },
    );

    expect(result).toMatchObject({ ok: false, error: "invalid_url" });
    expect(result.detail).toContain("does not resolve");
    expect(calls).toHaveLength(0);
  });
});

describe("createFirecrawlScrapeTool failures", () => {
  const cases = [
    { status: 401, code: "unauthorized" },
    { status: 402, code: "payment_required" },
    { status: 429, code: "rate_limited" },
    { status: 500, code: "server_error" },
    { status: 502, code: "server_error" },
  ] as const;

  for (const { status, code } of cases) {
    it(`answers ${code} for HTTP ${status} without leaking the key`, async () => {
      const { fetchImpl } = stubFetch({ success: false, error: "nope" }, { status });

      const raw = await textHandler<ScrapeInput>(
        createFirecrawlScrapeTool({ apiKey: KEY, fetchImpl, lookup: lookupTo(PUBLIC_IP) }),
      )({ url: "https://example.com/" });
      const result = JSON.parse(raw);

      expect(result).toMatchObject({ ok: false, error: code, status, url: "https://example.com/" });
      expect(result.message).toContain(`firecrawl_scrape_failed: HTTP ${status}`);
      expect(raw).not.toContain(KEY);
    });
  }

  it("passes the Retry-After seconds of a 429 to the model", async () => {
    const { fetchImpl } = stubFetch(
      { error: "slow" },
      { status: 429, headers: { "retry-after": "12" } },
    );

    const result = await scrape(
      { apiKey: KEY, fetchImpl, lookup: lookupTo(PUBLIC_IP) },
      { url: "https://example.com/" },
    );

    expect(result).toMatchObject({ error: "rate_limited", retry_after_seconds: 12 });
  });

  it("answers timeout when Firecrawl does not answer within timeoutMs", async () => {
    const fetchImpl = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });

    const result = await scrape(
      { apiKey: KEY, fetchImpl, lookup: lookupTo(PUBLIC_IP), timeoutMs: 20 },
      { url: "https://example.com/" },
    );

    expect(result).toMatchObject({ ok: false, error: "timeout" });
  });
});
