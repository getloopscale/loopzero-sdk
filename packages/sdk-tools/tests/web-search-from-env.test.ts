import { ConfigurationError } from "loopzero-sdk";
import { describe, expect, it, vi } from "vitest";
import { resolveWebSearchAdapter } from "../src/web-search-from-env.js";

describe("resolveWebSearchAdapter", () => {
  it("selects by table", () => {
    const off = resolveWebSearchAdapter({});
    expect(off.adapter).toBeUndefined();
    for (const n of [
      "LOOPZERO_SEARCH",
      "BRAVE_API_KEY",
      "TAVILY_API_KEY",
      "LOOPZERO_SEARCH_API_URL",
    ]) {
      expect(off.offReason).toContain(n);
    }
    const brave = resolveWebSearchAdapter({ BRAVE_API_KEY: "k" });
    expect(brave.provider).toBe("brave");
    expect(brave.secrets).toEqual(["k"]);
    expect(
      resolveWebSearchAdapter({
        LOOPZERO_SEARCH: "searxng:http://localhost:8888",
        BRAVE_API_KEY: "k",
      }).provider,
    ).toBe("searxng");
    expect(resolveWebSearchAdapter({ TAVILY_API_KEY: "t" }).provider).toBe("tavily");
    expect(
      resolveWebSearchAdapter({
        LOOPZERO_SEARCH_API_URL: "https://x",
        LOOPZERO_SEARCH_API_KEY: "g",
      }).provider,
    ).toBe("generic");
    expect(
      resolveWebSearchAdapter({ LOOPZERO_SEARCH: "off", BRAVE_API_KEY: "k" }).adapter,
    ).toBeUndefined();
  });

  it("treats blank as unset", () => {
    expect(resolveWebSearchAdapter({ BRAVE_API_KEY: "  " }).adapter).toBeUndefined();
  });

  it("refuses a half-configured generic pair", () => {
    expect(() => resolveWebSearchAdapter({ LOOPZERO_SEARCH_API_URL: "https://x" })).toThrow(
      /LOOPZERO_SEARCH_API_KEY/,
    );
  });

  it("refuses an explicit choice without its key", () => {
    expect(() => resolveWebSearchAdapter({ LOOPZERO_SEARCH: "tavily" })).toThrow(/TAVILY_API_KEY/);
  });

  it("refuses a bad searxng URL without echoing it", () => {
    let err: unknown;
    try {
      resolveWebSearchAdapter({ LOOPZERO_SEARCH: "searxng:ftp://x" });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigurationError);
    expect((err as Error).message).toContain("LOOPZERO_SEARCH");
    expect((err as Error).message).not.toContain("ftp://x");
  });

  it("refuses an unknown value", () => {
    expect(() => resolveWebSearchAdapter({ LOOPZERO_SEARCH: "bing" })).toThrow(ConfigurationError);
  });

  it("uses the injected fetch", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ results: [] })));
    const { adapter } = resolveWebSearchAdapter(
      { LOOPZERO_SEARCH: "searxng:http://localhost:8888" },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );
    await adapter?.("q", 3);
    expect(fetchImpl).toHaveBeenCalled();
  });
});

describe("resolveWebSearchAdapter with Firecrawl", () => {
  it("selects Firecrawl when LOOPZERO_SEARCH is firecrawl and masks its key", () => {
    const resolved = resolveWebSearchAdapter({
      LOOPZERO_SEARCH: "firecrawl",
      BRAVE_API_KEY: "b",
      FIRECRAWL_API_KEY: "fc-key",
    });

    expect(resolved.provider).toBe("firecrawl");
    expect(resolved.secrets).toEqual(["fc-key"]);
    expect(resolved.adapter).toBeTypeOf("function");
  });

  it("falls back to FIRECRAWL_API_KEY when it is the only key", () => {
    const resolved = resolveWebSearchAdapter({ FIRECRAWL_API_KEY: "fc-key" });

    expect(resolved.provider).toBe("firecrawl");
    expect(resolved.secrets).toEqual(["fc-key"]);
  });

  it("keeps every existing provider ahead of FIRECRAWL_API_KEY", () => {
    const withFirecrawl = { FIRECRAWL_API_KEY: "fc-key" };

    expect(resolveWebSearchAdapter({ ...withFirecrawl, BRAVE_API_KEY: "b" }).provider).toBe(
      "brave",
    );
    expect(resolveWebSearchAdapter({ ...withFirecrawl, TAVILY_API_KEY: "t" }).provider).toBe(
      "tavily",
    );
    expect(
      resolveWebSearchAdapter({
        ...withFirecrawl,
        LOOPZERO_SEARCH_API_URL: "https://x",
        LOOPZERO_SEARCH_API_KEY: "g",
      }).provider,
    ).toBe("generic");
    expect(
      resolveWebSearchAdapter({
        ...withFirecrawl,
        LOOPZERO_SEARCH: "searxng:http://localhost:8888",
      }).provider,
    ).toBe("searxng");
    expect(resolveWebSearchAdapter({ ...withFirecrawl, LOOPZERO_SEARCH: "off" }).adapter).toBe(
      undefined,
    );
  });

  it("names FIRECRAWL_API_KEY in the off reason", () => {
    expect(resolveWebSearchAdapter({}).offReason).toContain("FIRECRAWL_API_KEY");
    expect(resolveWebSearchAdapter({}).offReason).toContain("firecrawl");
  });

  it("treats a blank FIRECRAWL_API_KEY as unset", () => {
    expect(resolveWebSearchAdapter({ FIRECRAWL_API_KEY: "  " }).adapter).toBeUndefined();
  });

  it("refuses LOOPZERO_SEARCH=firecrawl without a key, naming the variable and not a value", () => {
    let err: unknown;
    try {
      resolveWebSearchAdapter({ LOOPZERO_SEARCH: "firecrawl", BRAVE_API_KEY: "secret-brave" });
    } catch (e) {
      err = e;
    }

    expect(err).toBeInstanceOf(ConfigurationError);
    expect((err as Error).message).toContain("FIRECRAWL_API_KEY");
    expect((err as Error).message).not.toContain("secret-brave");
  });

  it("lists firecrawl among the accepted values when LOOPZERO_SEARCH is unknown", () => {
    expect(() => resolveWebSearchAdapter({ LOOPZERO_SEARCH: "bing" })).toThrow(/firecrawl/);
  });

  it("sends the Firecrawl search through the injected fetch", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ success: true, data: { web: [] } })),
    );
    const { adapter } = resolveWebSearchAdapter(
      { LOOPZERO_SEARCH: "firecrawl", FIRECRAWL_API_KEY: "fc-key" },
      { fetchImpl: fetchImpl as unknown as typeof fetch },
    );

    await adapter?.("q", 3);

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.firecrawl.dev/v2/search",
      expect.objectContaining({ method: "POST" }),
    );
  });
});
