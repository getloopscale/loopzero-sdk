/**
 * Readable-content extraction for `web_fetch` (OC-63): the main content of an HTML page as Markdown
 * or plain text, with the article's metadata.
 *
 * Three OPTIONAL peers do the work, loaded lazily on the first extraction so a consumer that only
 * fetches raw bodies never loads them:
 *  - `linkedom` parses the HTML into a DOM (no browser, no script execution);
 *  - `@mozilla/readability` picks the main content and reads title, byline and site name;
 *  - `turndown` renders the selected HTML as Markdown.
 *
 * Plain text is rendered here, by a block-aware walk over the same DOM, because `textContent` runs
 * adjacent paragraphs and list items together.
 */

/** Output format of an extraction. */
type ReadableFormat = "markdown" | "text";

/** What an extraction yields. Metadata fields are absent when the page does not declare them. */
interface ReadableContent {
  readonly content: string;
  readonly title?: string;
  readonly byline?: string;
  readonly site_name?: string;
  readonly excerpt?: string;
  readonly published_time?: string;
  readonly lang?: string;
}

/** Why an extraction produced no content. */
type ReadableFailure =
  | { readonly ok: false; readonly error: "no_readable_content" }
  | {
      readonly ok: false;
      readonly error: "extractor_missing";
      readonly install: string;
      readonly message: string;
    }
  | { readonly ok: false; readonly error: "extraction_failed"; readonly message: string };

type ReadableOutcome = { readonly ok: true; readonly value: ReadableContent } | ReadableFailure;

const EXTRACTOR_INSTALL_COMMAND = "npm install @mozilla/readability linkedom turndown";

/** The slice of a DOM node the text renderer reads; linkedom's nodes satisfy it. */
interface DomNode {
  readonly nodeType: number;
  readonly nodeName: string;
  readonly textContent: string | null;
  readonly childNodes: ArrayLike<DomNode>;
  getAttribute?(name: string): string | null;
}

/** The slice of an element URL rewriting touches. */
interface DomElement extends DomNode {
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

/**
 * The slice of a parsed document this module reads. Declared here because the package compiles
 * without the DOM lib; linkedom's document satisfies it.
 */
interface ParsedDocument {
  readonly body: DomNode;
  querySelector(selector: string): DomElement | null;
  querySelectorAll(selector: string): Iterable<DomElement>;
}

type ReadabilityDocument = ConstructorParameters<
  typeof import("@mozilla/readability").Readability
>[0];

interface Engines {
  readonly parseHTML: (html: string) => { document: ParsedDocument };
  readonly Readability: typeof import("@mozilla/readability").Readability;
  readonly Turndown: typeof import("turndown");
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Loads the three peers, or the reason they could not be loaded. Nothing is cached, so installing
 * them mid-session takes effect on the next call (the same contract as `read_pdf`'s engine).
 */
async function loadEngines(): Promise<
  | { readonly ok: true; readonly engines: Engines }
  | { readonly ok: false; readonly message: string }
> {
  try {
    const [linkedom, readability, turndown] = await Promise.all([
      import("linkedom"),
      import("@mozilla/readability"),
      import("turndown"),
    ]);
    return {
      ok: true,
      engines: {
        parseHTML: (html) => linkedom.parseHTML(html) as unknown as { document: ParsedDocument },
        Readability: readability.Readability,
        Turndown: turndown.default,
      },
    };
  } catch (err) {
    return { ok: false, message: messageOf(err) };
  }
}

/** The URL relative references resolve against: the first `<base href>`, else the page URL. */
function documentBase(document: ParsedDocument, pageUrl: string): string {
  const baseHref = document.querySelector("base[href]")?.getAttribute("href");
  return (baseHref ? URL.parse(baseHref, pageUrl)?.href : undefined) ?? pageUrl;
}

/** Rewrites `attribute` of every element `selector` matches to an absolute URL. */
function absolutizeAttribute(
  document: ParsedDocument,
  selector: string,
  attribute: string,
  base: string,
): void {
  for (const element of document.querySelectorAll(selector)) {
    const raw = element.getAttribute(attribute) ?? "";
    const resolved = raw.startsWith("#") ? null : URL.parse(raw, base);
    if (resolved) element.setAttribute(attribute, resolved.href);
  }
}

/**
 * Rewrites every link and image URL to an absolute one. Readability resolves relative URIs against
 * `document.baseURI`, which linkedom leaves `null`, so without this step a relative link reaches the
 * model as a path it cannot follow. The first `<base href>` wins, resolved against the page URL, as a
 * browser does. In-page anchors (`#section`) are left as they are.
 */
function absolutizeUrls(document: ParsedDocument, pageUrl: string): void {
  const base = documentBase(document, pageUrl);
  absolutizeAttribute(document, "a[href]", "href", base);
  absolutizeAttribute(document, "img[src]", "src", base);
}

const BLOCK_ELEMENTS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "DD",
  "DETAILS",
  "DIV",
  "DL",
  "DT",
  "FIGCAPTION",
  "FIGURE",
  "FOOTER",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HEADER",
  "HR",
  "LI",
  "MAIN",
  "NAV",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "SUMMARY",
  "TABLE",
  "TR",
  "UL",
]);

/** Blocks that start on the next line rather than after a blank line. */
const LINE_BLOCKS = new Set(["DT", "LI", "TR"]);

/** Elements whose text is never prose: code, styling, embedded documents. */
const SKIPPED_ELEMENTS = new Set([
  "CANVAS",
  "EMBED",
  "IFRAME",
  "NOSCRIPT",
  "OBJECT",
  "SCRIPT",
  "STYLE",
  "SVG",
  "TEMPLATE",
]);

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;

/**
 * Private-use characters that fence a preformatted block's placeholder. They are stripped from page
 * text first, so a page cannot forge a placeholder.
 */
const PLACEHOLDER_OPEN = "";
const PLACEHOLDER_CLOSE = "";
const PLACEHOLDER_CHARS = /[]/g;
const PLACEHOLDER = /(\d+)/g;

/** Accumulates the text of a DOM walk; preformatted blocks wait behind placeholders. */
class TextRenderer {
  private readonly out: string[] = [];
  private readonly preformatted: string[] = [];

  walk(node: DomNode): void {
    if (node.nodeType === TEXT_NODE) {
      this.out.push((node.textContent ?? "").replace(PLACEHOLDER_CHARS, "").replace(/\s+/g, " "));
    } else if (node.nodeType === ELEMENT_NODE) {
      this.element(node, node.nodeName.toUpperCase());
    }
  }

  private element(node: DomNode, name: string): void {
    if (SKIPPED_ELEMENTS.has(name)) return;
    if (name === "BR") {
      this.out.push("\n");
      return;
    }
    if (name === "PRE") {
      this.preformatted.push((node.textContent ?? "").replace(/\n+$/, ""));
      this.out.push(
        `\n\n${PLACEHOLDER_OPEN}${this.preformatted.length - 1}${PLACEHOLDER_CLOSE}\n\n`,
      );
      return;
    }
    const isBlock = BLOCK_ELEMENTS.has(name);
    if (isBlock) this.out.push(LINE_BLOCKS.has(name) ? "\n" : "\n\n");
    if (name === "LI") this.out.push("- ");
    for (const child of Array.from(node.childNodes)) this.walk(child);
    this.out.push(this.suffix(node, name));
    if (isBlock) this.out.push("\n\n");
  }

  /** What follows an element's text: a cell separator, or a link's destination. */
  private suffix(node: DomNode, name: string): string {
    if (name === "TD" || name === "TH") return "\t";
    if (name !== "A") return "";
    const href = node.getAttribute?.("href") ?? "";
    const label = (node.textContent ?? "").trim();
    return /^https?:\/\//i.test(href) && href !== label ? ` (${href})` : "";
  }

  /** The collected text with lines trimmed, blank runs folded, and preformatted blocks restored. */
  result(): string {
    return this.out
      .join("")
      .split("\n")
      .map((line) => line.replace(/^[ \t]+|[ \t]+$/g, ""))
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()
      .replace(PLACEHOLDER, (_match, index: string) => this.preformatted[Number(index)] ?? "");
  }
}

/**
 * Renders a DOM subtree as plain text: one blank line between blocks, one line per list item and
 * table row, whitespace collapsed outside `<pre>`. A `<pre>` block keeps its text verbatim, indentation
 * included. A link keeps its destination after its text, `text (https://…)`, so following it stays
 * possible. Scripts, styles and embedded documents are skipped.
 */
function renderText(root: DomNode): string {
  const renderer = new TextRenderer();
  renderer.walk(root);
  return renderer.result();
}

const optionalField = (value: string | null | undefined): string | undefined => {
  const trimmed = value?.replace(/\s+/g, " ").trim();
  return trimmed ? trimmed : undefined;
};

type ParsedArticle = NonNullable<
  ReturnType<InstanceType<typeof import("@mozilla/readability").Readability>["parse"]>
>;

/** The article's metadata, each field present only when the page declares it. */
function articleMetadata(article: ParsedArticle): Omit<ReadableContent, "content"> {
  const fields = {
    title: optionalField(article.title),
    byline: optionalField(article.byline),
    site_name: optionalField(article.siteName),
    excerpt: optionalField(article.excerpt),
    published_time: optionalField(article.publishedTime),
    lang: optionalField(article.lang),
  };
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined));
}

/** Renders the HTML Readability selected in the requested format. */
function renderArticle(engines: Engines, articleHtml: string, format: ReadableFormat): string {
  if (format === "markdown") {
    const turndown = new engines.Turndown({
      headingStyle: "atx",
      codeBlockStyle: "fenced",
      bulletListMarker: "-",
      emDelimiter: "_",
    });
    return turndown.turndown(articleHtml).trim();
  }
  const { document } = engines.parseHTML(`<!doctype html><html><body>${articleHtml}</body></html>`);
  return renderText(document.body);
}

/** Extraction over already-loaded engines; {@link extractReadable} maps its exceptions. */
function extractWith(
  engines: Engines,
  html: string,
  pageUrl: string,
  format: ReadableFormat,
): ReadableOutcome {
  const { document } = engines.parseHTML(html);
  absolutizeUrls(document, pageUrl);
  const article = new engines.Readability(document as unknown as ReadabilityDocument).parse();
  if (!article || (article.textContent ?? "").trim() === "") {
    return { ok: false, error: "no_readable_content" };
  }
  const content = renderArticle(engines, article.content ?? "", format);
  if (content === "") return { ok: false, error: "no_readable_content" };
  return { ok: true, value: { content, ...articleMetadata(article) } };
}

/**
 * Extracts the main content of `html`, resolving links against `pageUrl` (the URL the body came
 * from, after redirects). Never throws: a missing peer is `extractor_missing` with the install
 * command, a parser or renderer exception is `extraction_failed` with its message, and a page whose
 * main content is empty is `no_readable_content`.
 */
export async function extractReadable(
  html: string,
  pageUrl: string,
  format: ReadableFormat,
): Promise<ReadableOutcome> {
  const loaded = await loadEngines();
  if (!loaded.ok) {
    return {
      ok: false,
      error: "extractor_missing",
      install: EXTRACTOR_INSTALL_COMMAND,
      message: loaded.message,
    };
  }
  try {
    return extractWith(loaded.engines, html, pageUrl, format);
  } catch (err) {
    return { ok: false, error: "extraction_failed", message: messageOf(err) };
  }
}

/**
 * Decodes a body with the charset the response declares: the `content-type` header first, then a
 * `<meta charset>` or `http-equiv` declaration in the first 2 KB, then UTF-8. An unknown label falls
 * through to the next source rather than failing.
 */
export function decodeHtmlBody(buffer: ArrayBuffer, contentType: string | undefined): string {
  const fromHeader = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType ?? "")?.[1];
  const head = new TextDecoder("latin1")
    .decode(buffer.slice(0, 2048))
    .replace(/<!--[\s\S]*?-->/g, "");
  const fromMeta = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1];
  for (const label of [fromHeader, fromMeta]) {
    if (!label) continue;
    try {
      return new TextDecoder(label).decode(buffer);
    } catch (err) {
      if (!(err instanceof RangeError)) throw err;
    }
  }
  return new TextDecoder("utf-8").decode(buffer);
}
