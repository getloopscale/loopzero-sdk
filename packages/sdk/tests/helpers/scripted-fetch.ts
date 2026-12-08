/**
 * A `fetch` double for HTTP backends with JSON bodies: it records each request and answers with
 * the next scripted response (the last one repeats). The native decision tests use it to check the
 * request the SDK builds against a provider's documented request, and to answer with that
 * provider's documented response.
 */

/** One request the double received. */
export interface ScriptedRequest {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

/** A `fetch` that records each request and answers with the next scripted response. */
export function scriptedFetch(...responses: Array<() => Response>): {
  fetch: typeof fetch;
  sent: ScriptedRequest[];
} {
  const sent: ScriptedRequest[] = [];
  const fake: typeof fetch = async (input, init) => {
    sent.push({
      url: String(input),
      headers: new Headers(init?.headers),
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    const next = responses[Math.min(sent.length - 1, responses.length - 1)];
    if (next === undefined) throw new Error("scriptedFetch: no scripted response");
    return next();
  };
  return { fetch: fake, sent };
}

/** A scripted JSON response. */
export function jsonResponse(body: unknown, status = 200): () => Response {
  return () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** The value a promise rejected with; fails the test when it resolves. */
export async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("rejectionOf: the promise resolved");
}
