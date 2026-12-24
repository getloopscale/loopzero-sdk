/**
 * `web_fetch` extraction modes (`extract_mode: "markdown" | "text"`) over real pages saved on
 * 2026-12-01 (`fixtures/web-fetch-pages-2026-12-01/pages.json` records each URL and content type).
 * The network is replaced by the tool's own `fetchImpl` / `lookup` seams, so the SSRF and redirect
 * guards still run on every call.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { decodeHtmlBody } from "../src/internal/readable-content.js";
import { createWebFetchTool, type WebFetchContentExtractor } from "../src/web-fetch.js";
import { createReadableContentExtractor } from "../src/web-fetch-readable.js";
import { textHandler } from "./text-handler.js";

type Opts = NonNullable<Parameters<typeof createWebFetchTool>[0]>;

const FIXTURES = join(import.meta.dirname, "fixtures", "web-fetch-pages-2026-12-01");
const manifest = JSON.parse(readFileSync(join(FIXTURES, "pages.json"), "utf8")) as {
  pages: Record<string, { url: string; content_type: string }>;
};

const readable = createReadableContentExtractor();

const publicLookup: Opts["lookup"] = async () => [{ address: "93.184.215.14" }];
const privateLookup: Opts["lookup"] = async () => [{ address: "10.0.0.7" }];

/** A fetch that answers every request with one body and content type, as a server would. */
function serving(body: string | Uint8Array, contentType: string | undefined): Opts["fetchImpl"] {
  return async () =>
    new Response(body, {
      status: 200,
      headers: contentType === undefined ? {} : { "content-type": contentType },
    });
}

/** The tool wired to answer with the saved page `file`. */
function toolForFixture(file: string, extra: Opts = {}) {
  const page = manifest.pages[file];
  if (!page) throw new Error(`fixture ${file} is not listed in pages.json`);
  const body = readFileSync(join(FIXTURES, file));
  return {
    url: page.url,
    run: textHandler(
      createWebFetchTool({
        contentExtractor: readable,
        lookup: publicLookup,
        fetchImpl: serving(new Uint8Array(body), page.content_type),
        ...extra,
      }),
    ),
  };
}

interface Extracted {
  ok: boolean;
  error?: string;
  extract_mode?: string;
  extractor?: string;
  content: string;
  title?: string;
  byline?: string;
  site_name?: string;
  published_time?: string;
  lang?: string;
  final_url?: string;
  length: number;
  truncated: boolean;
  status_code?: number;
  content_type?: string;
  detail?: string;
}

const parse = (out: string): Extracted => JSON.parse(out) as Extracted;

// The first extraction loads the parser, which can take seconds on a busy machine. No single test
// should pay for that.
beforeAll(async () => {
  const { url, run } = toolForFixture("news-npr-article.html");
  await run({ url, extract_mode: "markdown" });
}, 60_000);

describe("web_fetch markdown extraction on saved real pages", () => {
  it("returns_the_news_article_body_as_markdown_with_title_byline_site_and_date", async () => {
    const { url, run } = toolForFixture("news-npr-article.html");

    const result = parse(await run({ url, extract_mode: "markdown" }));

    expect(result).toMatchObject({
      ok: true,
      extract_mode: "markdown",
      extractor: "readability",
      status_code: 200,
      final_url: url,
      title: "Prabowo alleges Indonesia's former police chief wanted to kill him in a treason plot",
      byline: "The Associated Press",
      site_name: "NPR",
      published_time: "2026-11-30T10:52:50-05:00",
      lang: "en",
      truncated: false,
    });
    expect(result.content).toContain("JAKARTA, Indonesia — Indonesian President Prabowo Subianto");
    expect(result.content).not.toMatch(/<(div|script|style)\b/i);
    expect(result.length).toBe(result.content.length);
  });

  it("keeps_the_blog_post_byline_headings_and_absolute_links", async () => {
    const { url, run } = toolForFixture("blog-rust-parallel-frontend.html");

    const result = parse(await run({ url, extract_mode: "markdown" }));

    expect(result.ok).toBe(true);
    expect(result.title).toBe("Enabling the parallel frontend on nightly | Rust Blog");
    expect(result.byline).toBe("Nov. 16, 2026 · Jakub Beránek on behalf of the Compiler Team");
    expect(result.content).toContain("## Context");
    expect(result.content).toContain(
      "[previous post](https://blog.rust-lang.org/2023/11/09/parallel-rustc/#existing-intraprocess-parallelism-the-back-end)",
    );
  });

  it("resolves_relative_links_of_the_docs_page_against_the_page_url_and_fences_code", async () => {
    const { url, run } = toolForFixture("docs-mdn-content-type.html");

    const result = parse(await run({ url, extract_mode: "markdown" }));

    expect(result.ok).toBe(true);
    expect(result.title).toBe("Content-Type header - HTTP | MDN");
    expect(result.site_name).toBe("MDN Web Docs");
    expect(result.content).toContain(
      "(https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/MIME_types)",
    );
    // No relative markdown link survives: every destination is absolute or an in-page anchor.
    expect(result.content).not.toMatch(/\]\(\/(?!\/)/);
    expect(result.content).toContain(
      "```\nContent-Type: text/html; charset=utf-8\nContent-Type: multipart/form-data; boundary=ExampleBoundaryString\n```",
    );
  });
});

describe("web_fetch text extraction", () => {
  it("renders_the_docs_page_as_plain_text_with_links_after_their_text_and_code_verbatim", async () => {
    const { url, run } = toolForFixture("docs-mdn-content-type.html");

    const result = parse(await run({ url, extract_mode: "text" }));

    expect(result.ok).toBe(true);
    expect(result.extract_mode).toBe("text");
    expect(result.content).toContain(
      "media type (https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/MIME_types)",
    );
    expect(result.content).toContain(
      "Content-Type: text/html; charset=utf-8\nContent-Type: multipart/form-data; boundary=ExampleBoundaryString",
    );
    // Neither markup, markdown syntax nor inline stylesheet text reaches the model.
    // (The page's own code samples show `<form>` and `<input>` as text, so only layout tags are checked.)
    expect(result.content).not.toMatch(/<(div|span|p|a|section|article|h2)[\s>]/i);
    expect(result.content).not.toContain("```");
    expect(result.content).not.toContain("light-dark(");
  });

  it("keeps_the_indentation_inside_preformatted_blocks", async () => {
    const html =
      "<html><head><title>Snippet</title></head><body><article><h1>Snippet</h1>" +
      `<p>${"A paragraph long enough for Readability to keep it as content. ".repeat(10)}</p>` +
      '<pre>fn main() {\n    println!("hi");\n}</pre></article></body></html>';
    const run = textHandler(
      createWebFetchTool({
        contentExtractor: readable,
        lookup: publicLookup,
        fetchImpl: serving(html, "text/html"),
      }),
    );

    const result = parse(await run({ url: "https://snippet.test/", extract_mode: "text" }));

    expect(result.content).toContain('fn main() {\n    println!("hi");\n}');
  });
});

describe("web_fetch extraction caps", () => {
  it("cuts_the_content_at_max_chars_and_appends_an_explicit_truncation_marker", async () => {
    const { url, run } = toolForFixture("news-npr-article.html");
    const full = parse(await run({ url, extract_mode: "markdown" }));

    const cut = parse(await run({ url, extract_mode: "markdown", max_chars: 500 }));

    expect(cut.truncated).toBe(true);
    expect(cut.length).toBe(full.length);
    expect(cut.content.startsWith(full.content.slice(0, 500))).toBe(true);
    expect(cut.content.slice(500)).toBe(
      `\n\n[content truncated: showing the first 500 of ${full.length} characters; call again with a larger max_chars, up to the tool's limit, to read more]`,
    );
  });

  it("never_returns_more_than_the_factory_limit_even_when_the_model_asks_for_more", async () => {
    const { url, run } = toolForFixture("docs-mdn-content-type.html", { maxExtractedChars: 1000 });

    const result = parse(await run({ url, extract_mode: "markdown", max_chars: 50_000 }));

    expect(result.truncated).toBe(true);
    expect(result.content).toContain("showing the first 1000 of");
  });

  it("refuses_a_factory_limit_that_is_not_a_positive_integer", () => {
    expect(() =>
      createWebFetchTool({
        contentExtractor: readable,
        maxExtractedChars: 0,
      }),
    ).toThrow("createWebFetchTool: maxExtractedChars must be a positive integer, got 0");
  });

  it("does_not_split_a_surrogate_pair_at_the_cut", async () => {
    const run = textHandler(
      createWebFetchTool({
        contentExtractor: readable,
        lookup: publicLookup,
        fetchImpl: serving("ab😀cd", "text/plain; charset=utf-8"),
      }),
    );

    const result = parse(
      await run({ url: "https://emoji.test/", extract_mode: "text", max_chars: 3 }),
    );

    expect(result.truncated).toBe(true);
    expect(result.content.startsWith("ab\n\n[content truncated: showing the first 2 of 6")).toBe(
      true,
    );
  });

  it("still_refuses_a_body_over_one_megabyte_before_extracting", async () => {
    const run = textHandler(
      createWebFetchTool({
        contentExtractor: readable,
        lookup: publicLookup,
        fetchImpl: serving("x".repeat(1024 * 1024 + 1), "text/html"),
      }),
    );

    const result = parse(await run({ url: "https://big.test/", extract_mode: "markdown" }));

    expect(result).toMatchObject({ ok: false, error: "too_large" });
  });
});

describe("web_fetch extraction by content type", () => {
  it("leaves_the_raw_contract_unchanged_when_no_extract_mode_is_given", async () => {
    const { url, run } = toolForFixture("blog-rust-parallel-frontend.html");
    const body = readFileSync(join(FIXTURES, "blog-rust-parallel-frontend.html"), "utf8");

    const result = JSON.parse(await run({ url })) as Record<string, unknown>;

    expect(result).toEqual({
      ok: true,
      content: body,
      status_code: 200,
      content_type: "text/html; charset=utf-8",
    });
  });

  it("uses_the_factory_default_extract_mode_when_the_model_passes_none", async () => {
    const { url, run } = toolForFixture("blog-rust-parallel-frontend.html", {
      defaultExtractMode: "markdown",
    });

    const result = parse(await run({ url }));

    expect(result.extract_mode).toBe("markdown");
    expect(result.content).toContain("## Context");
  });

  it("extracts_html_served_without_a_content_type", async () => {
    const body = readFileSync(join(FIXTURES, "blog-rust-parallel-frontend.html"));
    const run = textHandler(
      createWebFetchTool({
        contentExtractor: readable,
        lookup: publicLookup,
        fetchImpl: serving(new Uint8Array(body), undefined),
      }),
    );

    const result = parse(await run({ url: "https://blog.test/post", extract_mode: "markdown" }));

    expect(result).toMatchObject({ ok: true, extractor: "readability" });
  });

  it("passes_plain_text_and_json_through_without_extraction", async () => {
    const text = parse(
      await textHandler(
        createWebFetchTool({
          contentExtractor: readable,
          lookup: publicLookup,
          fetchImpl: serving("line one\nline two", "text/plain"),
        }),
      )({ url: "https://plain.test/", extract_mode: "text" }),
    );
    const json = parse(
      await textHandler(
        createWebFetchTool({
          contentExtractor: readable,
          lookup: publicLookup,
          fetchImpl: serving('{"a":1}', "application/problem+json"),
        }),
      )({ url: "https://json.test/", extract_mode: "markdown" }),
    );

    expect(text).toMatchObject({ ok: true, extractor: "none", content: "line one\nline two" });
    expect(json).toMatchObject({ ok: true, extractor: "none", content: '{"a":1}' });
    expect(json.title).toBeUndefined();
  });

  it("refuses_a_pdf_with_unsupported_content_type", async () => {
    const run = textHandler(
      createWebFetchTool({
        contentExtractor: readable,
        lookup: publicLookup,
        fetchImpl: serving(
          new Uint8Array(readFileSync(join(import.meta.dirname, "fixtures", "hello.pdf"))),
          "application/pdf",
        ),
      }),
    );

    const result = parse(
      await run({ url: "https://files.test/report.pdf", extract_mode: "markdown" }),
    );

    expect(result).toEqual({
      ok: false,
      error: "unsupported_content_type",
      url: "https://files.test/report.pdf",
      status_code: 200,
      content_type: "application/pdf",
      detail:
        'extract_mode "markdown" reads HTML, plain text, Markdown and JSON; "application/pdf" is none of them',
    });
  });

  it("refuses_a_body_with_no_content_type_that_is_not_html", async () => {
    const run = textHandler(
      createWebFetchTool({
        contentExtractor: readable,
        lookup: publicLookup,
        fetchImpl: serving(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), undefined),
      }),
    );

    const result = parse(await run({ url: "https://files.test/blob", extract_mode: "text" }));

    expect(result).toMatchObject({
      ok: false,
      error: "unsupported_content_type",
      detail:
        'extract_mode "text" reads HTML, plain text, Markdown and JSON; the response declared no content type',
    });
  });

  it("reports_no_readable_content_for_a_javascript_shell_page", async () => {
    const shell =
      '<!doctype html><html><head><title>App</title></head><body><div id="root"></div>' +
      '<script src="/app.js"></script></body></html>';
    const run = textHandler(
      createWebFetchTool({
        contentExtractor: readable,
        lookup: publicLookup,
        fetchImpl: serving(shell, "text/html"),
      }),
    );

    const result = parse(await run({ url: "https://spa.test/", extract_mode: "markdown" }));

    expect(result).toMatchObject({
      ok: false,
      error: "no_readable_content",
      url: "https://spa.test/",
      status_code: 200,
    });
    expect(result.detail).toContain('retry with extract_mode "raw"');
  });
});

describe("web_fetch extraction keeps the network guards", () => {
  it("blocks_a_private_address_in_extract_mode", async () => {
    const run = textHandler(
      createWebFetchTool({
        contentExtractor: readable,
        lookup: privateLookup,
        fetchImpl: serving("<p>x</p>", "text/html"),
      }),
    );

    const result = parse(await run({ url: "http://intranet.test/", extract_mode: "markdown" }));

    expect(result).toMatchObject({ ok: false, error: "ssrf_blocked" });
  });

  it("resolves_links_against_the_url_after_the_redirect", async () => {
    let hop = 0;
    const html =
      "<html><head><title>Moved</title></head><body><article>" +
      `<p>${"Body text that Readability keeps as the main content of the page. ".repeat(10)}` +
      '<a href="next">the next page</a></p></article></body></html>';
    const redirecting: Opts["fetchImpl"] = async () => {
      hop += 1;
      if (hop === 1) {
        return new Response(null, {
          status: 301,
          headers: { location: "https://new.test/docs/page" },
        });
      }
      const final = new Response(html, { status: 200, headers: { "content-type": "text/html" } });
      // A real fetch reports the URL it answered for; a constructed Response has none.
      Object.defineProperty(final, "url", { value: "https://new.test/docs/page" });
      return final;
    };
    const run = textHandler(
      createWebFetchTool({
        contentExtractor: readable,
        lookup: publicLookup,
        fetchImpl: redirecting,
      }),
    );

    const result = parse(await run({ url: "https://old.test/page", extract_mode: "markdown" }));

    expect(result.final_url).toBe("https://new.test/docs/page");
    expect(result.content).toContain("[the next page](https://new.test/docs/next)");
  });

  it("still_refuses_a_redirect_when_redirects_are_blocked", async () => {
    const run = textHandler(
      createWebFetchTool({
        contentExtractor: readable,
        maxRedirects: 0,
        lookup: publicLookup,
        fetchImpl: async () =>
          new Response(null, { status: 302, headers: { location: "https://elsewhere.test/" } }),
      }),
    );

    const result = parse(await run({ url: "https://start.test/", extract_mode: "text" }));

    expect(result).toMatchObject({ ok: false, error: "redirect_blocked" });
  });
});

describe("web_fetch extraction decodes the declared charset", () => {
  const cafe1252 = new Uint8Array([0x63, 0x61, 0x66, 0xe9]); // "café" in windows-1252

  it("decodes_with_the_charset_of_the_content_type_header", () => {
    expect(decodeHtmlBody(cafe1252.buffer, "text/html; charset=windows-1252")).toBe("café");
  });

  it("decodes_with_the_meta_charset_when_the_header_has_none", () => {
    const head = new TextEncoder().encode('<meta charset="iso-8859-1">');
    const body = new Uint8Array([...head, ...cafe1252]);

    expect(decodeHtmlBody(body.buffer, "text/html")).toBe('<meta charset="iso-8859-1">café');
  });

  it("falls_back_to_utf8_when_the_declared_label_is_unknown", () => {
    const utf8 = new TextEncoder().encode("café");

    expect(decodeHtmlBody(utf8.buffer, "text/html; charset=not-a-charset")).toBe("café");
  });
});

describe("web_fetch without a content extractor", () => {
  it("keeps_the_schema_without_extract_mode_and_the_original_description", () => {
    const tool = createWebFetchTool();
    const shape = tool.inputSchema.properties as Record<string, unknown>;

    expect(Object.keys(shape).sort()).toEqual(["timeout_ms", "url"]);
    expect(tool.description).toBe(
      "Fetch the contents of a URL via HTTP/HTTPS. Use only for URLs the user provided or that you " +
        "are confident help with the task; never invent or guess URLs. Rejects non-http(s) URLs and " +
        "is SSRF-guarded by default (private/loopback/link-local/cloud-metadata hosts are refused " +
        "with an ssrf_blocked error). The response body is capped at 1 MB. Returns " +
        "{ ok, content, status_code, content_type } or { ok: false, error }.",
    );
  });

  it("offers_extract_mode_and_max_chars_once_an_extractor_is_configured", () => {
    const tool = createWebFetchTool({ contentExtractor: readable });
    const shape = tool.inputSchema.properties as Record<string, unknown>;

    expect(Object.keys(shape).sort()).toEqual(["extract_mode", "max_chars", "timeout_ms", "url"]);
    expect(tool.description).toContain('Pass extract_mode "markdown" or "text"');
  });

  it("refuses_a_non_raw_default_mode_with_no_extractor", () => {
    expect(() => createWebFetchTool({ defaultExtractMode: "markdown" })).toThrow(
      'createWebFetchTool: defaultExtractMode "markdown" needs a contentExtractor',
    );
  });
});

describe("web_fetch with a custom content extractor", () => {
  it("reports_extraction_failed_when_the_extractor_throws_instead_of_answering", async () => {
    const throwing: WebFetchContentExtractor = {
      extract: async () => {
        throw new Error("extractor service unreachable");
      },
    };
    const run = textHandler(
      createWebFetchTool({
        contentExtractor: throwing,
        lookup: publicLookup,
        fetchImpl: serving("<p>x</p>", "text/html"),
      }),
    );

    const result = parse(await run({ url: "https://page.test/", extract_mode: "markdown" }));

    expect(result).toEqual({
      ok: false,
      error: "extraction_failed",
      message: "extractor service unreachable",
      url: "https://page.test/",
      status_code: 200,
      content_type: "text/html",
    });
  });

  it("hands_the_extractor_the_body_the_final_url_and_the_format", async () => {
    const seen: Array<{
      url: string;
      format: string;
      contentType: string | undefined;
      bytes: number;
    }> = [];
    const recording: WebFetchContentExtractor = {
      extract: async (request) => {
        seen.push({
          url: request.url,
          format: request.format,
          contentType: request.contentType,
          bytes: request.body.byteLength,
        });
        return { ok: true, extractor: "recording", content: "extracted", title: "T" };
      },
    };
    const run = textHandler(
      createWebFetchTool({
        contentExtractor: recording,
        lookup: publicLookup,
        fetchImpl: serving("<p>hello</p>", "text/html"),
      }),
    );

    const result = parse(await run({ url: "https://page.test/a", extract_mode: "text" }));

    expect(seen).toEqual([
      { url: "https://page.test/a", format: "text", contentType: "text/html", bytes: 12 },
    ]);
    expect(result).toMatchObject({
      ok: true,
      extractor: "recording",
      extract_mode: "text",
      content: "extracted",
      title: "T",
      length: 9,
      truncated: false,
    });
  });
});
