/**
 * Cut extracted text to a character budget with a marker the model can read. Shared by `web_fetch`
 * (markdown and text extraction) and the Firecrawl tools, so every tool that hands the model a page
 * truncates it the same way.
 */

/** The marker appended to cut content. It names both sizes so the model knows what it lost. */
function truncationMarker(shown: number, total: number): string {
  return `\n\n[content truncated: showing the first ${shown} of ${total} characters; call again with a larger max_chars, up to the tool's limit, to read more]`;
}

/**
 * Cuts `content` to `maxChars` characters and appends the truncation marker. The cut never splits
 * a UTF-16 surrogate pair.
 */
export function truncateExtractedContent(
  content: string,
  maxChars: number,
): { readonly content: string; readonly truncated: boolean } {
  if (content.length <= maxChars) return { content, truncated: false };
  let end = maxChars;
  const last = content.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return {
    content: content.slice(0, end) + truncationMarker(end, content.length),
    truncated: true,
  };
}
