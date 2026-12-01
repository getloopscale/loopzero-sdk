/**
 * Wraps every function a `node:fs` / `node:fs/promises` module exports so each call is recorded in
 * `calls` before it is forwarded to the real implementation. Used from a `vi.mock` factory to prove
 * that a tool configured with an injected backend never reaches the local disk.
 *
 * Only modules vitest loads through its own graph see the mock (the tool sources under test).
 * Dependencies Node loads directly, such as the built `loopzero-sdk`, are not covered.
 */
export function recordingModule<T extends object>(actual: T, label: string, calls: string[]): T {
  const wrap = (source: object, prefix: string): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(source)) {
      out[key] =
        typeof value === "function"
          ? (...args: unknown[]) => {
              calls.push(`${prefix}.${key}`);
              return (value as (...a: unknown[]) => unknown).apply(source, args);
            }
          : value;
    }
    return out;
  };
  const wrapped = wrap(actual, label);
  const fallback = (actual as { default?: object }).default;
  if (fallback !== undefined && typeof fallback === "object") {
    wrapped.default = wrap(fallback, label);
  }
  return wrapped as T;
}
