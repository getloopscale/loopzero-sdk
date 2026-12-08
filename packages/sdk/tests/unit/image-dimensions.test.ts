/**
 * `imageDimensions` reads the width and height from the header of a PNG, JPEG or WebP, the three
 * formats Liquid's decision endpoint takes. Each header below is built from the format's
 * specification (PNG IHDR, JPEG SOFn after an APP0 segment, WebP's VP8, VP8L and VP8X chunks); a
 * file cut after its header is enough, because nothing after the dimensions is read.
 */

import { describe, expect, it } from "vitest";

import { imageDimensions } from "../../src/internal/decision/image-dimensions.js";
import { jpegHeader, pngHeader, webpLosslessHeader } from "../helpers/image-headers.js";

function u16le(value: number): number[] {
  return [value & 0xff, (value >> 8) & 0xff];
}

function u24le(value: number): number[] {
  return [value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff];
}

const RIFF = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];

describe("imageDimensions", () => {
  it("reads a PNG's IHDR", () => {
    expect(imageDimensions(pngHeader(3200, 1600))).toEqual({ width: 3200, height: 1600 });
  });

  it("reads a baseline JPEG's SOF0 after an APP0 segment", () => {
    expect(imageDimensions(jpegHeader(640, 480))).toEqual({ width: 640, height: 480 });
  });

  it("reads a progressive JPEG's SOF2", () => {
    expect(imageDimensions(jpegHeader(1024, 768, 0xc2))).toEqual({ width: 1024, height: 768 });
  });

  it("reads a lossy WebP's VP8 frame header", () => {
    const chunk = [0x56, 0x50, 0x38, 0x20, 0, 0, 0, 0, 0, 0, 0, 0x9d, 0x01, 0x2a];
    const bytes = Uint8Array.from([...RIFF, ...chunk, ...u16le(800), ...u16le(600)]);

    expect(imageDimensions(bytes)).toEqual({ width: 800, height: 600 });
  });

  it("reads a lossless WebP's VP8L header", () => {
    expect(imageDimensions(webpLosslessHeader(4000, 3))).toEqual({ width: 4000, height: 3 });
  });

  it("reads an extended WebP's VP8X canvas size", () => {
    const chunk = [0x56, 0x50, 0x38, 0x58, 10, 0, 0, 0, 0, 0, 0, 0];
    const bytes = Uint8Array.from([...RIFF, ...chunk, ...u24le(1919), ...u24le(1079)]);

    expect(imageDimensions(bytes)).toEqual({ width: 1920, height: 1080 });
  });

  it("answers undefined for bytes that are none of the three", () => {
    expect(imageDimensions(Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]))).toBeUndefined();
    expect(imageDimensions(new Uint8Array(0))).toBeUndefined();
  });

  it("answers undefined for a header cut before the dimensions", () => {
    expect(imageDimensions(pngHeader(10, 10).subarray(0, 18))).toBeUndefined();
    expect(imageDimensions(jpegHeader(10, 10).subarray(0, 24))).toBeUndefined();
  });

  it("answers undefined for a JPEG whose scan starts before any frame header", () => {
    const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x08, 0, 0, 0, 0, 0, 0]);

    expect(imageDimensions(bytes)).toBeUndefined();
  });
});
