/**
 * Refuse a URL a tool would hand to a remote fetcher (Firecrawl) unless it is a public http(s)
 * address. It applies the checks `screenedFetch` applies before its first hop: the scheme must be
 * http or https, and every address the host resolves to must pass `resolveAndScreen` (no loopback,
 * private, link-local, CGNAT, metadata or reserved range). It also refuses credentials in the URL,
 * which would otherwise be handed to a third party.
 *
 * The remote fetcher resolves the name again on its own side and follows redirects there, so this
 * check stops the model from asking for an internal address; it cannot screen what a public page
 * redirects to after the request leaves this process.
 */

import { resolveAndScreen, SsrfBlockedError } from "./network-guard.js";

/** The DNS resolver signature `resolveAndScreen` takes. */
export type PublicUrlLookup = (
  host: string,
  opts: { all: true },
) => Promise<Array<{ address: string }>>;

/** A refusal, shaped as the JSON a tool returns. */
export interface PublicUrlRefusal {
  readonly ok: false;
  readonly error: "invalid_url" | "ssrf_blocked";
  readonly url: string;
  readonly detail: string;
}

/** `{ ok: true, url }` for a public http(s) URL, a {@link PublicUrlRefusal} otherwise. */
export async function screenPublicUrl(
  raw: string,
  lookup: PublicUrlLookup | undefined,
): Promise<{ readonly ok: true; readonly url: string } | PublicUrlRefusal> {
  const refuse = (error: PublicUrlRefusal["error"], detail: string): PublicUrlRefusal => ({
    ok: false,
    error,
    url: raw,
    detail,
  });
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return refuse("invalid_url", "not an absolute URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return refuse("invalid_url", "only http and https URLs are allowed");
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return refuse("invalid_url", "URLs with credentials are not allowed");
  }
  try {
    await resolveAndScreen(parsed.hostname, lookup ? { lookup } : {});
  } catch (err) {
    if (err instanceof SsrfBlockedError) return refuse("ssrf_blocked", err.message);
    return refuse("invalid_url", "the host does not resolve");
  }
  return { ok: true, url: raw };
}
