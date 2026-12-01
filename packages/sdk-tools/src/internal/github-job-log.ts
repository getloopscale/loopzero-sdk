/**
 * Read the end of a GitHub Actions job log.
 *
 * `GET /repos/{o}/{r}/actions/jobs/{id}/logs` (docs.github.com "Workflow jobs" REST API 2022-11-28,
 * read 2026-12-01) answers 302 with a short-lived signed URL on GitHub's log storage. Observed on
 * 2026-12-01 against `nodejs/node`:
 *   - without a token the endpoint answers 403 `Must have admin rights to Repository.`, even for a
 *     public repository, so reading a log needs a token;
 *   - the redirect points at `productionresultssa<N>.blob.core.windows.net`;
 *   - that storage honours an explicit range (`Range: bytes=a-b` gives 206 with `Content-Range`) but
 *     ignores a suffix range (`bytes=-N` gave 200 with the whole 18 MB body), so the tail is read as
 *     HEAD for the size, then an explicit range.
 *
 * The signed URL is a credential in itself: it is fetched without the GitHub token, never followed
 * further, and never put in a result or an error message.
 */

import {
  ApiRequestFailure,
  type FixedOriginClientSettings,
  getRedirectLocation,
  readCappedText,
} from "./fixed-origin-client.js";

const LOG_HOST_SUFFIXES = [".blob.core.windows.net", ".actions.githubusercontent.com"];

/** Whether a log download URL points at GitHub's log storage over plain HTTPS. */
export function isGithubLogStorageUrl(url: URL): boolean {
  return (
    url.protocol === "https:" &&
    url.username === "" &&
    url.password === "" &&
    url.port === "" &&
    LOG_HOST_SUFFIXES.some((suffix) => url.hostname.endsWith(suffix))
  );
}

/** The end of a job log, cut at a line boundary when it does not start at byte 0. */
export interface JobLogTail {
  text: string;
  totalBytes: number;
  startByte: number;
}

function storageFailure(err: unknown, timeout: AbortSignal, timeoutMs: number): ApiRequestFailure {
  if (err instanceof ApiRequestFailure) return err;
  if (timeout.aborted) return new ApiRequestFailure("timeout", { timeout_ms: timeoutMs });
  const name = (err as { name?: unknown } | null)?.name;
  if (name === "AbortError") return new ApiRequestFailure("aborted");
  // The message of a transport error may quote the signed URL; only the error's name leaves.
  return new ApiRequestFailure("log_unavailable", {
    reason: "log storage request failed",
    error_name: typeof name === "string" ? name : "unknown",
  });
}

async function storageRequest(
  settings: FixedOriginClientSettings,
  url: URL,
  init: { method: "HEAD" | "GET"; headers?: Record<string, string> },
  signal: AbortSignal,
): Promise<Response> {
  return settings.fetchImpl(url.href, {
    method: init.method,
    headers: { "user-agent": "loopzero-sdk-tools", ...init.headers },
    credentials: "omit",
    redirect: "error",
    signal,
  });
}

function declaredLength(response: Response): number {
  const raw = response.headers.get("content-length");
  if (raw === null || !/^\d+$/.test(raw)) {
    throw new ApiRequestFailure("log_unavailable", {
      reason: "log storage did not report the log size",
    });
  }
  return Number(raw);
}

async function readTail(
  settings: FixedOriginClientSettings,
  url: URL,
  maxBytes: number,
  signal: AbortSignal,
): Promise<JobLogTail> {
  const head = await storageRequest(settings, url, { method: "HEAD" }, signal);
  await head.body?.cancel();
  if (!head.ok) {
    throw new ApiRequestFailure("log_unavailable", {
      reason: "log storage refused the size request",
      status: head.status,
    });
  }
  const totalBytes = declaredLength(head);
  if (totalBytes === 0) return { text: "", totalBytes, startByte: 0 };
  const startByte = Math.max(0, totalBytes - maxBytes);
  const range = `bytes=${startByte}-${totalBytes - 1}`;
  const response = await storageRequest(
    settings,
    url,
    { method: "GET", headers: { range } },
    signal,
  );
  const expectedRange = `bytes ${startByte}-${totalBytes - 1}/${totalBytes}`;
  const partialOk =
    response.status === 206 && response.headers.get("content-range") === expectedRange;
  if (!(partialOk || (response.status === 200 && startByte === 0))) {
    await response.body?.cancel();
    throw new ApiRequestFailure("log_unavailable", {
      reason: "log storage did not answer the requested byte range",
      status: response.status,
    });
  }
  let text = await readCappedText(response, maxBytes);
  // A byte range can start inside a line (or a multi-byte character): keep whole lines only.
  if (startByte > 0) {
    const newline = text.indexOf("\n");
    text = newline < 0 ? "" : text.slice(newline + 1);
  }
  return { text, totalBytes, startByte };
}

/**
 * Download the last `maxBytes` of job `jobId`'s log. Throws only {@link ApiRequestFailure}: the
 * API's own failures (`forbidden` without a token, `not_found`, `gone` once the log expired), or
 * `log_unavailable` / `timeout` / `aborted` from the storage request.
 */
export async function readJobLogTail(
  settings: FixedOriginClientSettings,
  repositoryPath: string,
  jobId: number,
  maxBytes: number,
  runSignal: AbortSignal | undefined,
): Promise<JobLogTail> {
  const location = await getRedirectLocation(
    settings,
    `${repositoryPath}/actions/jobs/${jobId}/logs`,
    { signal: runSignal },
  );
  if (!isGithubLogStorageUrl(location)) {
    throw new ApiRequestFailure("log_unavailable", {
      reason: "the log download points outside GitHub's log storage",
    });
  }
  const timeout = AbortSignal.timeout(settings.timeoutMs);
  const signal = runSignal === undefined ? timeout : AbortSignal.any([timeout, runSignal]);
  try {
    return await readTail(settings, location, maxBytes, signal);
  } catch (err) {
    throw storageFailure(err, timeout, settings.timeoutMs);
  }
}
