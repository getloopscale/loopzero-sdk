/**
 * The visible text of one streamed Chat Completions `delta.content`.
 *
 * The OpenAI wire sends a string. Some gateways send an array of typed blocks instead: Neon AI
 * Gateway documents that its Claude models stream `[{ type: "reasoning", summary }, { type: "text",
 * text }]` once they reason, and Gemini models `{ type: "text", text, thoughtSignature }`
 * (https://neon.com/docs/ai-gateway/models.md, read 2026-12-02). Before this, such a chunk failed
 * the `typeof content === "string"` check and its answer text was dropped without a word.
 *
 * Only `text` blocks are the answer. A `reasoning` block's `summary` has no documented element
 * shape, so it is not turned into reasoning text here; an `image_url` block is not text.
 *
 * @internal
 */
export function textOfContentDelta(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  let text = "";
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const { type, text: blockText } = block as { type?: unknown; text?: unknown };
    if (type === "text" && typeof blockText === "string") text += blockText;
  }
  return text;
}
