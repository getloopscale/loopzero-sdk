/**
 * Image headers built from each format's specification, cut right after the dimensions. They are
 * enough for code that reads the size and stops there, and keep the fixtures a few bytes long.
 */

function u16be(value: number): number[] {
  return [(value >> 8) & 0xff, value & 0xff];
}

function u32be(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

/** PNG signature and IHDR: 8-bit RGBA, as most encoders write it. */
export function pngHeader(width: number, height: number): Uint8Array {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const ihdr = [
    0,
    0,
    0,
    13,
    0x49,
    0x48,
    0x44,
    0x52,
    ...u32be(width),
    ...u32be(height),
    8,
    6,
    0,
    0,
    0,
  ];
  return Uint8Array.from([...signature, ...ihdr]);
}

/** SOI, a JFIF APP0 segment, then a frame header (`sof` 0xC0 baseline by default). */
export function jpegHeader(width: number, height: number, sof = 0xc0): Uint8Array {
  const app0 = [0xff, 0xe0, ...u16be(16), 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const frame = [0xff, sof, ...u16be(17), 8, ...u16be(height), ...u16be(width), 3];
  return Uint8Array.from([0xff, 0xd8, ...app0, ...frame]);
}

/** RIFF/WEBP with a VP8L chunk, whose 14-bit fields hold the width and height minus one. */
export function webpLosslessHeader(width: number, height: number): Uint8Array {
  const riff = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
  const bits = (width - 1) | ((height - 1) << 14);
  const fields = [bits & 0xff, (bits >> 8) & 0xff, (bits >> 16) & 0xff, (bits >>> 24) & 0xff];
  return Uint8Array.from([...riff, 0x56, 0x50, 0x38, 0x4c, 0, 0, 0, 0, 0x2f, ...fields]);
}

/** `bytes` as the base64 `data:` URL a decision request carries. */
export function dataUrl(mediaType: string, bytes: Uint8Array): string {
  return `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
}
