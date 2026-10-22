/**
 * B-498 type test, compiled by `pnpm --filter @getloopscale/loopzero-sdk typecheck` (the tsconfig includes
 * `tests/**`). A failed run's `result.error.cause` is a `LoopZeroAgentError`, so a caller can
 * branch with `instanceof` without narrowing an `unknown` first.
 *
 * `tests/internal/runtime/typed-run-error.test.ts` calls both helpers, so the file is reachable.
 */
import type { LoopZeroAgentError } from "../../src/errors.js";
import type { RunErrorDetail } from "../../src/types/run.js";

export function causeOf(detail: RunErrorDetail): LoopZeroAgentError | undefined {
  return detail.cause;
}

export function detailWithForeignCause(): RunErrorDetail {
  return {
    message: "a plain Error is not a LoopZeroAgentError",
    // @ts-expect-error RunErrorDetail.cause accepts only a LoopZeroAgentError
    cause: new Error("plain"),
  };
}
