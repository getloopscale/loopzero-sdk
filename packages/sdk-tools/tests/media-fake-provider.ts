/**
 * A scripted provider for the media generation tests: each request is matched, in order, against
 * the next expected step, and every request is recorded with its headers so a test can assert what
 * left the process. Typed as the published `MediaFetch`, so a change to that signature breaks here.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { MediaFetch } from "../src/media-generation.js";

export interface RecordedRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}

export type Reply = (request: RecordedRequest, init: RequestInit) => Response | Promise<Response>;

export interface FakeProvider {
  fetchImpl: MediaFetch;
  requests: RecordedRequest[];
}

/** Replies in order; a request past the script fails the test loudly. */
export function scriptedProvider(...replies: Reply[]): FakeProvider {
  const requests: RecordedRequest[] = [];
  let next = 0;
  const fetchImpl: MediaFetch = async (url, init) => {
    const headers = Object.fromEntries(
      Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    const body = typeof init.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    const request = { method: init.method ?? "GET", url, headers, body };
    requests.push(request);
    const reply = replies[next++];
    if (reply === undefined) throw new Error(`unscripted request ${request.method} ${url}`);
    init.signal?.throwIfAborted();
    return reply(request, init);
  };
  return { fetchImpl, requests };
}

export const json =
  (value: unknown, status = 200): Reply =>
  () =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "content-type": "application/json" },
    });

export const bytes =
  (data: Uint8Array, contentType: string | null): Reply =>
  () =>
    new Response(data, {
      status: 200,
      headers: contentType === null ? {} : { "content-type": contentType },
    });

/** A recorded error body from `tests/fixtures/media-generation-recordings-2026-12-01/`. */
export function recorded(name: string, status: number): Reply {
  const text = readFileSync(
    join(import.meta.dirname, "fixtures/media-generation-recordings-2026-12-01", `${name}.json`),
    "utf8",
  );
  return () => new Response(text, { status, headers: { "content-type": "application/json" } });
}

/** A reply that never settles until the request's signal aborts, like `fetch` on a stalled server. */
export const hang: Reply = (_request, init) =>
  new Promise((_resolve, reject) => {
    const signal = init.signal;
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

/** The first bytes of an MP4 file: a box size, then `ftyp`. */
export const MP4_HEAD = new Uint8Array([
  0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
]);
