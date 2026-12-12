/**
 * The numeric limits the text-extracting readers (`read_pdf`, `extract_document`) take, validated
 * once at construction so a bad limit fails the factory call instead of the first tool call.
 *
 * Internal module, not part of the public API.
 */

import { z } from "zod";

const limitsSchema = z.object({
  maxBytes: z.number().int().positive(),
  maxChars: z.number().int().positive(),
});

/** A reader's ceilings: bytes read from storage, characters returned to the model. */
export type ReaderLimits = z.infer<typeof limitsSchema>;

/**
 * The given limits over `defaults`, or a `RangeError` naming `factory` and every invalid field
 * (`createReadPdfTool: invalid options (maxBytes: …)`).
 */
export function parseReaderLimits(
  factory: string,
  given: { maxBytes?: number; maxChars?: number },
  defaults: ReaderLimits,
): ReaderLimits {
  const parsed = limitsSchema.safeParse({
    maxBytes: given.maxBytes ?? defaults.maxBytes,
    maxChars: given.maxChars ?? defaults.maxChars,
  });
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ");
    throw new RangeError(`${factory}: invalid options (${detail})`);
  }
  return parsed.data;
}
