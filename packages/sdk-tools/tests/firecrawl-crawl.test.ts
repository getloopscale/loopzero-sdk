import { describe, expect, it } from "vitest";

import { createFirecrawlCrawlTool, FIRECRAWL_MAX_CRAWL_LIMIT } from "../src/firecrawl.js";
import { textHandler } from "./text-handler.js";

const KEY = "fc-test-key";
const API = "https://api.firecrawl.dev/v2";
const CRAWL_ID = "123e4567-e89b-12d3-a456-426614174000";
const STATUS_URL = `${API}/crawl/${CRAWL_ID}`;
const lookup = async () => [{ address: "93.184.216.34" }];

interface Reply {
  status?: number;
  body: unknown;
  headers?: Record<string, string>;
}

/**
 * A scripted Firecrawl: each `method url` key has a queue of replies, consumed in order, and the
 * last reply repeats. Every request is recorded.
 */
function firecrawl(script: Record<string, Reply[]>) {
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  const fetchImpl = async (url: string, init?: RequestInit): Promise<Response> => {
    const method = init?.method ?? "GET";
    calls.push({
      method,
      url,
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
    });
    const queue = script[`${method} ${url}`];
    if (queue === undefined || queue.length === 0) {
      throw new Error(`unscripted request: ${method} ${url}`);
    }
    const reply = (queue.length > 1 ? queue.shift() : queue[0]) as Reply;
    return new Response(JSON.stringify(reply.body), {
      status: reply.status ?? 200,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return { fetchImpl, calls };
}

const started: Reply = { body: { success: true, id: CRAWL_ID, url: STATUS_URL } };

function page(n: number, markdown = `# Page ${n}`) {
  return {
    markdown,
    metadata: { title: `Title ${n}`, sourceURL: `https://example.com/${n}`, statusCode: 200 },
  };
}

type CrawlInput = {
  url: string;
  limit?: number;
  include_paths?: string[];
  exclude_paths?: string[];
  max_chars_per_page?: number;
};

async function crawl(
  options: Partial<Parameters<typeof createFirecrawlCrawlTool>[0]>,
  input: CrawlInput,
) {
  const tool = createFirecrawlCrawlTool({
    apiKey: KEY,
    lookup,
    pollIntervalMs: 1,
    ...options,
  });
  const raw = await textHandler<CrawlInput>(tool)(input);
  return { raw, result: JSON.parse(raw) };
}

describe("createFirecrawlCrawlTool limit", () => {
  it("sends the default limit of 25 pages with markdown main content", async () => {
    const { fetchImpl, calls } = firecrawl({
      [`POST ${API}/crawl`]: [started],
      [`GET ${STATUS_URL}`]: [
        { body: { status: "completed", total: 1, completed: 1, creditsUsed: 1, data: [page(1)] } },
      ],
    });

    await crawl({ fetchImpl }, { url: "https://example.com" });

    expect(calls[0]).toEqual({
      method: "POST",
      url: `${API}/crawl`,
      body: {
        url: "https://example.com",
        limit: 25,
        scrapeOptions: { formats: ["markdown"], onlyMainContent: true },
      },
    });
  });

  it("forwards the model's limit and path filters", async () => {
    const { fetchImpl, calls } = firecrawl({
      [`POST ${API}/crawl`]: [started],
      [`GET ${STATUS_URL}`]: [{ body: { status: "completed", data: [page(1)] } }],
    });

    await crawl(
      { fetchImpl },
      {
        url: "https://example.com",
        limit: 7,
        include_paths: ["^/blog/.*"],
        exclude_paths: ["^/tag/"],
      },
    );

    expect(calls[0]?.body).toMatchObject({
      limit: 7,
      includePaths: ["^/blog/.*"],
      excludePaths: ["^/tag/"],
    });
  });

  it("caps the hard maximum at 100 pages", () => {
    expect(FIRECRAWL_MAX_CRAWL_LIMIT).toBe(100);
    expect(() => createFirecrawlCrawlTool({ apiKey: KEY, maxLimit: 101 })).toThrow(/100/);
    expect(() => createFirecrawlCrawlTool({ apiKey: KEY, defaultLimit: 150 })).toThrow(/100/);
    expect(() => createFirecrawlCrawlTool({ apiKey: KEY, defaultLimit: 0 })).toThrow(
      /defaultLimit/,
    );
  });

  it("advertises the ceiling to the model as the schema maximum of limit", () => {
    const defaults = createFirecrawlCrawlTool({ apiKey: KEY });
    const narrowed = createFirecrawlCrawlTool({ apiKey: KEY, maxLimit: 40 });

    const limitOf = (tool: { inputSchema: Record<string, unknown> }) =>
      (tool.inputSchema.properties as Record<string, { maximum?: number }>).limit;

    expect(limitOf(defaults)?.maximum).toBe(100);
    expect(limitOf(narrowed)?.maximum).toBe(40);
  });

  it("refuses a limit above the ceiling before anything is sent", async () => {
    const { fetchImpl, calls } = firecrawl({});

    const overCap = crawl({ fetchImpl, maxLimit: 40 }, { url: "https://example.com", limit: 41 });
    const overHard = crawl({ fetchImpl }, { url: "https://example.com", limit: 5000 });

    await expect(overCap).rejects.toThrow(/limit/);
    await expect(overHard).rejects.toThrow(/limit/);
    expect(calls).toHaveLength(0);
  });
});

describe("createFirecrawlCrawlTool polling", () => {
  it("polls until the crawl completes and reports pages, credits and trimmed markdown", async () => {
    const { fetchImpl, calls } = firecrawl({
      [`POST ${API}/crawl`]: [started],
      [`GET ${STATUS_URL}`]: [
        { body: { status: "scraping", total: 2, completed: 0, creditsUsed: 0, data: [] } },
        { body: { status: "scraping", total: 2, completed: 1, creditsUsed: 1, data: [page(1)] } },
        {
          body: {
            status: "completed",
            total: 2,
            completed: 2,
            creditsUsed: 2,
            data: [page(1), page(2, "z".repeat(300))],
          },
        },
      ],
    });

    const { result } = await crawl(
      { fetchImpl, maxCharsPerPage: 50 },
      { url: "https://example.com" },
    );

    expect(calls.filter((c) => c.method === "GET")).toHaveLength(3);
    expect(result).toMatchObject({
      ok: true,
      status: "completed",
      crawl_id: CRAWL_ID,
      page_count: 2,
      total: 2,
      completed: 2,
      credits_used: 2,
      partial: false,
    });
    expect(result.pages[0]).toEqual({
      url: "https://example.com/1",
      title: "Title 1",
      length: 8,
      truncated: false,
      content: "# Page 1",
    });
    expect(result.pages[1].truncated).toBe(true);
    expect(result.pages[1].length).toBe(300);
    expect(result.pages[1].content).toContain("[content truncated: showing the first 50 of 300");
  });

  it("follows next links on the Firecrawl origin until the limit is reached", async () => {
    const next = `${STATUS_URL}?skip=2`;
    const { fetchImpl } = firecrawl({
      [`POST ${API}/crawl`]: [started],
      [`GET ${STATUS_URL}`]: [
        { body: { status: "completed", total: 4, completed: 4, data: [page(1), page(2)], next } },
      ],
      [`GET ${next}`]: [{ body: { status: "completed", data: [page(3), page(4)] } }],
    });

    const { result } = await crawl({ fetchImpl }, { url: "https://example.com", limit: 3 });

    expect(result.page_count).toBe(3);
    expect(result.pages.map((p: { url: string }) => p.url)).toEqual([
      "https://example.com/1",
      "https://example.com/2",
      "https://example.com/3",
    ]);
  });

  it("does not send the key to a next link on another origin and marks the result partial", async () => {
    const { fetchImpl, calls } = firecrawl({
      [`POST ${API}/crawl`]: [started],
      [`GET ${STATUS_URL}`]: [
        {
          body: {
            status: "completed",
            total: 3,
            completed: 3,
            data: [page(1)],
            next: "https://evil.example/steal",
          },
        },
      ],
    });

    const { result } = await crawl({ fetchImpl }, { url: "https://example.com" });

    expect(calls.some((c) => new URL(c.url).hostname === "evil.example")).toBe(false);
    expect(result).toMatchObject({ ok: true, partial: true, page_count: 1 });
    expect(result.partial_reason).toContain("origin");
  });

  it("marks a completed crawl partial when fewer pages succeeded than were attempted", async () => {
    const { fetchImpl } = firecrawl({
      [`POST ${API}/crawl`]: [started],
      [`GET ${STATUS_URL}`]: [
        { body: { status: "completed", total: 3, completed: 1, creditsUsed: 3, data: [page(1)] } },
      ],
    });

    const { result } = await crawl({ fetchImpl }, { url: "https://example.com" });

    expect(result).toMatchObject({ ok: true, partial: true, credits_used: 3 });
    expect(result.partial_reason).toContain("1 of 3");
  });

  it("answers empty_crawl rather than an empty success when the crawl completes with no page", async () => {
    const { fetchImpl } = firecrawl({
      [`POST ${API}/crawl`]: [started],
      [`GET ${STATUS_URL}`]: [
        { body: { status: "completed", total: 0, completed: 0, creditsUsed: 0, data: [] } },
      ],
    });

    const { result } = await crawl({ fetchImpl }, { url: "https://example.com" });

    expect(result).toMatchObject({
      ok: false,
      error: "empty_crawl",
      crawl_id: CRAWL_ID,
      credits_used: 0,
    });
  });

  it("answers crawl_failed with the pages scraped before the failure", async () => {
    const { fetchImpl } = firecrawl({
      [`POST ${API}/crawl`]: [started],
      [`GET ${STATUS_URL}`]: [
        { body: { status: "failed", total: 5, completed: 1, creditsUsed: 1, data: [page(1)] } },
      ],
    });

    const { result } = await crawl({ fetchImpl }, { url: "https://example.com" });

    expect(result).toMatchObject({
      ok: false,
      error: "crawl_failed",
      status: "failed",
      crawl_id: CRAWL_ID,
      completed: 1,
      total: 5,
      credits_used: 1,
      page_count: 1,
    });
    expect(result.pages[0].url).toBe("https://example.com/1");
  });

  it("answers crawl_failed for a cancelled crawl", async () => {
    const { fetchImpl } = firecrawl({
      [`POST ${API}/crawl`]: [started],
      [`GET ${STATUS_URL}`]: [{ body: { status: "cancelled", data: [] } }],
    });

    const { result } = await crawl({ fetchImpl }, { url: "https://example.com" });

    expect(result).toMatchObject({ ok: false, error: "crawl_failed", status: "cancelled" });
  });

  it("cancels the crawl on timeout and returns the partial pages it has", async () => {
    const { fetchImpl, calls } = firecrawl({
      [`POST ${API}/crawl`]: [started],
      [`GET ${STATUS_URL}`]: [
        { body: { status: "scraping", total: 9, completed: 1, creditsUsed: 1, data: [page(1)] } },
      ],
      [`DELETE ${STATUS_URL}`]: [{ body: { status: "cancelled" } }],
    });

    const { result } = await crawl(
      { fetchImpl, timeoutMs: 30, pollIntervalMs: 5 },
      { url: "https://example.com" },
    );

    expect(result).toMatchObject({
      ok: false,
      error: "crawl_timeout",
      crawl_id: CRAWL_ID,
      status: "scraping",
      cancelled: true,
      completed: 1,
      total: 9,
      credits_used: 1,
      page_count: 1,
    });
    expect(calls.at(-1)?.method).toBe("DELETE");
  });

  it("says when the timed-out crawl could not be cancelled", async () => {
    const { fetchImpl } = firecrawl({
      [`POST ${API}/crawl`]: [started],
      [`GET ${STATUS_URL}`]: [{ body: { status: "scraping", data: [] } }],
      [`DELETE ${STATUS_URL}`]: [{ status: 500, body: { error: "boom" } }],
    });

    const { result } = await crawl(
      { fetchImpl, timeoutMs: 20, pollIntervalMs: 5 },
      { url: "https://example.com" },
    );

    expect(result).toMatchObject({ ok: false, error: "crawl_timeout", cancelled: false });
    expect(result.detail).toContain("may keep spending credits");
  });

  it("answers invalid_response when Firecrawl accepts the crawl without an id", async () => {
    const { fetchImpl } = firecrawl({ [`POST ${API}/crawl`]: [{ body: { success: true } }] });

    const { result } = await crawl({ fetchImpl }, { url: "https://example.com" });

    expect(result).toMatchObject({ ok: false, error: "invalid_response" });
  });
});

describe("createFirecrawlCrawlTool failures", () => {
  const cases = [
    { status: 401, code: "unauthorized" },
    { status: 402, code: "payment_required" },
    { status: 429, code: "rate_limited" },
    { status: 500, code: "server_error" },
  ] as const;

  for (const { status, code } of cases) {
    it(`answers ${code} when starting the crawl gets HTTP ${status}`, async () => {
      const { fetchImpl, calls } = firecrawl({
        [`POST ${API}/crawl`]: [{ status, body: { success: false, error: "nope" } }],
      });

      const { raw, result } = await crawl({ fetchImpl }, { url: "https://example.com" });

      expect(result).toMatchObject({ ok: false, error: code, status });
      expect(result.message).toContain(`firecrawl_crawl_failed: HTTP ${status}`);
      expect(raw).not.toContain(KEY);
      expect(calls).toHaveLength(1);
    });
  }

  it("keeps the crawl id and progress when a status poll fails", async () => {
    const { fetchImpl } = firecrawl({
      [`POST ${API}/crawl`]: [started],
      [`GET ${STATUS_URL}`]: [
        { body: { status: "scraping", total: 4, completed: 2, creditsUsed: 2, data: [] } },
        { status: 503, body: { error: "unavailable" } },
      ],
    });

    const { result } = await crawl({ fetchImpl }, { url: "https://example.com" });

    expect(result).toMatchObject({
      ok: false,
      error: "server_error",
      crawl_id: CRAWL_ID,
      completed: 2,
      credits_used: 2,
    });
  });

  it("refuses private and non-http URLs before starting a crawl", async () => {
    for (const url of ["http://127.0.0.1/", "http://169.254.169.254/", "file:///etc/hosts"]) {
      const { fetchImpl, calls } = firecrawl({});

      const { result } = await crawl({ fetchImpl }, { url });

      expect(result.ok).toBe(false);
      expect(["ssrf_blocked", "invalid_url"]).toContain(result.error);
      expect(calls).toHaveLength(0);
    }
  });

  it("refuses a name that resolves to a private address before starting a crawl", async () => {
    const { fetchImpl, calls } = firecrawl({});

    const { result } = await crawl(
      { fetchImpl, lookup: async () => [{ address: "192.168.1.1" }] },
      { url: "http://router.example/" },
    );

    expect(result).toMatchObject({ ok: false, error: "ssrf_blocked" });
    expect(calls).toHaveLength(0);
  });
});
