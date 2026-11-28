// The engine's only exception type. `code` is stable and maps to the
// user-facing catalogue (src/errors.ts); `ctx` holds allowlisted numbers
// for logs, never document content.

import type { ErrorCode, OpName } from "../contracts.ts";

export interface EngineErrorContext {
  op?: OpName;
  /** Developer message from a fixed template; may be logged. */
  msg?: string;
  cause?: unknown;
}

export class EngineError extends Error {
  readonly code: ErrorCode;
  readonly op?: OpName;

  constructor(code: ErrorCode, ctx: EngineErrorContext = {}) {
    super(ctx.msg ?? code, ctx.cause === undefined ? undefined : { cause: ctx.cause });
    this.name = "EngineError";
    this.code = code;
    this.op = ctx.op;
  }
}

export function isEngineError(e: unknown): e is EngineError {
  return e instanceof EngineError;
}
