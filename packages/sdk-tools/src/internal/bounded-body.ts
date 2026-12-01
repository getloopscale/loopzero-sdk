/**
 * Read a response body as a stream and stop at a ceiling, so an oversized answer is refused
 * without being buffered. Shared by the fixed-origin API client and the voice backends, which
 * differ only in the error they throw for an oversized body.
 */

/** How the body went over the ceiling: by its declared length, or by the bytes that arrived. */
export type BodyOverLimit = { declaredBytes: number } | { receivedAtLeast: number };

/**
 * The whole body as bytes. More than `limit` bytes (declared by `content-length` before any byte is
 * read, or counted while reading) cancels the body and throws what `overLimit` builds.
 */
export async function readBodyWithinLimit(
  response: Response,
  limit: number,
  overLimit: (excess: BodyOverLimit) => Error,
): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel();
    throw overLimit({ declaredBytes: declared });
  }
  if (response.body === null) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > limit) {
      await reader.cancel();
      throw overLimit({ receivedAtLeast: received });
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
