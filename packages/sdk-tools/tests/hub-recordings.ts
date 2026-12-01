/**
 * Recorded GitHub REST and Hugging Face Hub answers (2026-12-01) and a fake `fetch` that serves
 * them by URL. Each file's source URL and status are listed in `recordings.json` next to them.
 * A recording is the documented shape as the service actually sent it, so a mapper tested here is
 * tested against the real field names rather than against a shape someone typed from memory.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { CustomTool } from "loopzero-sdk";

const DIR = join(import.meta.dirname, "fixtures", "hub-api-recordings-2026-12-01");

/** Parse one recorded JSON body. */
export function recording(name: string): unknown {
  return JSON.parse(readFileSync(join(DIR, `${name}.json`), "utf8")) as unknown;
}

/** The recorded model card text. */
export function recordedCard(): string {
  return readFileSync(join(DIR, "hub-model-card.md"), "utf8");
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

export function textResponse(
  body: string,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", ...headers },
  });
}

export interface RecordedCall {
  url: string;
  init: RequestInit | undefined;
}

/**
 * A fake `fetch` answering from `routes`: the first route whose key the URL starts with (after the
 * origin is matched exactly) wins. An unrouted URL fails the test loudly instead of hanging.
 */
export function routedFetch(routes: Record<string, () => Response>) {
  const calls: RecordedCall[] = [];
  const keys = Object.keys(routes).sort((a, b) => b.length - a.length);
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const key = keys.find((candidate) => url === candidate || url.startsWith(candidate));
    if (key === undefined) throw new Error(`routedFetch: no route for ${url}`);
    const route = routes[key];
    if (route === undefined) throw new Error(`routedFetch: empty route for ${url}`);
    return route();
  };
  return { calls, fetchImpl: fetchImpl as typeof fetch };
}

/** Call a tool's handler as the SDK would and parse its JSON string result. */
export async function runTool(
  tool: CustomTool,
  input: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<{ raw: string; result: Record<string, unknown> }> {
  const out = await tool.handler(input, signal === undefined ? undefined : { signal });
  if (typeof out !== "string") throw new Error("expected a string tool result");
  return { raw: out, result: JSON.parse(out) as Record<string, unknown> };
}

/** Headers of the request a call carried, lower-cased. */
export function headersOf(call: RecordedCall | undefined): Record<string, string> {
  return (call?.init?.headers ?? {}) as Record<string, string>;
}
