// Global capture (SPEC §8.1): anything uncaught becomes E_UNEXPECTED (or the
// AppError it already is), is logged, and shows a toast. CSP violations are
// logged by directive only; the blocked URL could contain a path.

import { toAppError } from "../errors.ts";
import { logger } from "./state/logs.svelte.ts";
import { showError } from "./state/toasts.svelte.ts";

function stackOf(e: unknown): string | undefined {
  return e instanceof Error ? e.stack : undefined;
}

export function installGlobalCapture(): void {
  window.addEventListener("error", (e) => {
    const err = toAppError(e.error);
    logger.error({ code: err.code, msg: "uncaught error", stack: stackOf(e.error) });
    showError(err);
  });
  window.addEventListener("unhandledrejection", (e) => {
    const err = toAppError(e.reason);
    logger.error({ code: err.code, msg: "unhandled rejection", stack: stackOf(e.reason) });
    showError(err);
  });
  document.addEventListener("securitypolicyviolation", (e) => {
    logger.error({ code: "E_UNEXPECTED", msg: `csp violation ${e.effectiveDirective}` });
  });
}
