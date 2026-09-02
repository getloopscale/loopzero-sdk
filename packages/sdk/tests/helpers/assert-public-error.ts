import { expect } from "vitest";

import { LoopZeroAgentError } from "../../src/index.js";

type ErrorCtor<T extends Error = Error> = new (...args: never[]) => T;

export interface PublicErrorShape {
  ctor: ErrorCtor;
  /**
   * The error's own `name`. OPTIONAL, and not defaulted from `ctor`: a call site may legitimately
   * assert against a BASE class — `toBeInstanceOf(LoopZeroAgentError)` on an
   * `UnsupportedRunOperationError` — and deriving the name from the constructor there would assert
   * something false. Omit it and the name is only required to be a string.
   */
  name?: string;
  code?: string;
  isRetryable?: boolean;
  protoErrorCode?: string;
  message?: RegExp;
  cause?: unknown;
  extra?: Record<string, unknown>;
}

export function expectPublicError(error: unknown, shape: PublicErrorShape): asserts error is Error {
  expect(error).toBeInstanceOf(shape.ctor);
  expect(error).toBeInstanceOf(LoopZeroAgentError);
  expect(error).toMatchObject({
    name: shape.name ?? expect.any(String),
    message: shape.message ?? expect.any(String),
    isRetryable: shape.isRetryable ?? expect.any(Boolean),
  });

  if (shape.code !== undefined) expect((error as { code?: string }).code).toBe(shape.code);
  if (shape.protoErrorCode !== undefined) {
    expect((error as { protoErrorCode?: string }).protoErrorCode).toBe(shape.protoErrorCode);
  }
  if (shape.cause !== undefined) expect((error as { cause?: unknown }).cause).toBe(shape.cause);
  if (shape.extra) expect(error).toMatchObject(shape.extra);
}
