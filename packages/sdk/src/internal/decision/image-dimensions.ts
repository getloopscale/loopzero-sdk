/**
 * The width and height in the header of a PNG, JPEG or WebP, read without decoding the image. A
 * decision backend uses it to refuse, before any request, an image its provider documents it will
 * refuse. Layouts, from each format's specification:
 *
 * - PNG: the 8-byte signature, then the IHDR chunk with the width and height as big-endian 32-bit
 *   integers at bytes 16 and 20.
 * - JPEG: segments after SOI (`FF D8`); a frame header (SOF0 to SOF15, less DHT `C4`, JPG `C8` and
 *   DAC `CC`) holds the height and width as big-endian 16-bit integers after its precision byte.
 * - WebP: `RIFF`, a size, `WEBP`, then a `VP8 ` chunk (14-bit width and height after the frame
 *   tag and start code `9D 01 2A`), a `VP8L` chunk (14-bit width and height minus one after the
 *   `2F` signature) or a `VP8X` chunk (24-bit canvas width and height minus one).
 *
 * @internal
 */

export interface ImageDimensions {
  width: number;
  height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

/** JPEG markers that carry no length: TEM, RST0 to RST7, and a second SOI. */
function isStandalone(marker: number): boolean {
  return marker === 0x01 || marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7);
}

function isFrameHeader(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

function ascii(bytes: Uint8Array, at: number, text: string): boolean {
  return [...text].every((char, index) => bytes[at + index] === char.charCodeAt(0));
}

function sized(width: number, height: number): ImageDimensions | undefined {
  return width > 0 && height > 0 ? { width, height } : undefined;
}

function png(bytes: Uint8Array, view: DataView): ImageDimensions | undefined {
  if (bytes.length < 24 || !ascii(bytes, 12, "IHDR")) return undefined;
  return sized(view.getUint32(16), view.getUint32(20));
}

/** One JPEG segment: the offset of the next one, or the answer the walk ends on. */
type JpegStep = { next: number } | { found: ImageDimensions | undefined };

function jpegSegment(bytes: Uint8Array, view: DataView, at: number): JpegStep {
  if (bytes[at] !== 0xff) return { found: undefined };
  const marker = bytes[at + 1] as number;
  if (marker === 0xff) return { next: at + 1 }; // fill byte before a marker
  if (isStandalone(marker)) return { next: at + 2 };
  if (marker === 0xda || marker === 0xd9 || at + 4 > bytes.length) return { found: undefined };
  if (!isFrameHeader(marker)) return { next: at + 2 + view.getUint16(at + 2) };
  if (at + 9 > bytes.length) return { found: undefined };
  return { found: sized(view.getUint16(at + 7), view.getUint16(at + 5)) };
}

function jpeg(bytes: Uint8Array, view: DataView): ImageDimensions | undefined {
  let at = 2;
  while (at + 1 < bytes.length) {
    const step = jpegSegment(bytes, view, at);
    if ("found" in step) return step.found;
    at = step.next;
  }
  return undefined;
}

function vp8(bytes: Uint8Array, view: DataView): ImageDimensions | undefined {
  if (bytes.length < 30 || bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) {
    return undefined;
  }
  return sized(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff);
}

function vp8l(bytes: Uint8Array, view: DataView): ImageDimensions | undefined {
  if (bytes.length < 25 || bytes[20] !== 0x2f) return undefined;
  const bits = view.getUint32(21, true);
  return sized((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
}

function u24le(bytes: Uint8Array, at: number): number {
  return (
    (bytes[at] as number) | ((bytes[at + 1] as number) << 8) | ((bytes[at + 2] as number) << 16)
  );
}

function vp8x(bytes: Uint8Array): ImageDimensions | undefined {
  if (bytes.length < 30) return undefined;
  return sized(u24le(bytes, 24) + 1, u24le(bytes, 27) + 1);
}

function webp(bytes: Uint8Array, view: DataView): ImageDimensions | undefined {
  if (bytes.length < 16 || !ascii(bytes, 8, "WEBP")) return undefined;
  if (ascii(bytes, 12, "VP8 ")) return vp8(bytes, view);
  if (ascii(bytes, 12, "VP8L")) return vp8l(bytes, view);
  if (ascii(bytes, 12, "VP8X")) return vp8x(bytes);
  return undefined;
}

/** The dimensions in `bytes`' header, or `undefined` when it is not a PNG, JPEG or WebP header. */
export function imageDimensions(bytes: Uint8Array): ImageDimensions | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) return png(bytes, view);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpeg(bytes, view);
  if (ascii(bytes, 0, "RIFF")) return webp(bytes, view);
  return undefined;
}
