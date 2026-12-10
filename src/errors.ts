// User-facing error catalogue (SPEC §8.2). Every ErrorCode has an entry; the
// type below makes a missing one a compile error and test/unit/errors.test.ts
// fails CI on an empty title or hint.

import type { AppError, ErrorAction, ErrorCode, OpName, SerializedCause, Severity } from "./contracts.ts";
import { ERROR_CODES } from "./contracts.ts";
import { EngineError } from "./engine/errors.ts";

export const ACTIONS: readonly ErrorAction[] = ["retry", "enter-password", "open-logs", "reload", "open-report", "show-matches"];

export interface CatalogueEntry {
  severity: Severity;
  title: string;
  hint: string;
  actions: ErrorAction[];
}

export const CATALOGUE: Record<ErrorCode, CatalogueEntry> = {
  E_NOT_PDF: { severity: "error", title: "That file isn't a PDF", hint: "Check the file type, or export it to PDF first", actions: [] },
  E_PDF_CORRUPT: { severity: "error", title: "This PDF is damaged", hint: 'Try re-saving it from the original app, or "Print to PDF"', actions: ["open-logs"] },
  E_PASSWORD_REQUIRED: { severity: "warn", title: "This PDF is password-protected", hint: "Enter the password to continue", actions: ["enter-password"] },
  E_PASSWORD_WRONG: { severity: "error", title: "Wrong password", hint: "Check caps lock and try again", actions: ["enter-password"] },
  E_PERMISSION_DENIED: { severity: "error", title: "The file's owner blocked editing", hint: "Decrypt it with the owner password first", actions: ["enter-password"] },
  E_OUT_OF_MEMORY: { severity: "error", title: "File too large for this browser", hint: "Split it into smaller parts, close other tabs, or use a desktop browser", actions: ["retry"] },
  E_WASM_INIT: { severity: "fatal", title: "The PDF engine couldn't start", hint: "Update your browser. WebAssembly must be enabled", actions: ["reload"] },
  E_WORKER_CRASH: { severity: "error", title: "The engine stopped unexpectedly", hint: "Your files are safe on your device. Re-open them and retry", actions: ["retry", "open-logs"] },
  E_VERIFY_FAILED: { severity: "error", title: "Output didn't pass safety checks", hint: 'Review the report before downloading. Try "Flatten to images" for redaction', actions: ["open-report"] },
  E_REDACT_LEAK: { severity: "warn", title: "Redacted text still appears elsewhere", hint: "Add boxes over the highlighted matches", actions: ["show-matches"] },
  E_NO_SELECTION: { severity: "warn", title: "Nothing selected", hint: "Select pages or draw a box first", actions: [] },
  E_BAD_OPTIONS: { severity: "warn", title: "Those settings don't work", hint: "Check the highlighted settings and try again", actions: [] },
  E_DOWNSAMPLE_UNSUPPORTED: { severity: "info", title: "Image compression limited", hint: "Lossless compression was applied instead", actions: [] },
  E_UNSUPPORTED_FORMAT: { severity: "error", title: "That file type isn't supported here", hint: "PDFs open in PDF mode. Images (JPEG, PNG, WebP, GIF, BMP) open in Image mode", actions: [] },
  E_IMAGE_DECODE: { severity: "error", title: "This image can't be read", hint: "The file may be damaged. Try re-saving it from the original app", actions: ["open-logs"] },
  E_IMAGE_TOO_LARGE: { severity: "error", title: "Image too large for this browser", hint: "Reduce its size first, or use a desktop browser", actions: [] },
  E_CROP_HIDES_ONLY: { severity: "info", title: "Cropped area is hidden, not removed", hint: 'Use "Remove cropped area" to delete it from the file', actions: [] },
  E_UNEXPECTED: { severity: "error", title: "Something went wrong", hint: "Retry. If it repeats, download the logs and open an issue", actions: ["retry", "open-logs"] },
};

function serializeCause(c: unknown): SerializedCause | undefined {
  if (c === undefined) return undefined;
  if (c instanceof Error) return { name: c.name, message: c.message, stack: c.stack };
  if (c && typeof c === "object" && "message" in c) {
    const o = c as Partial<SerializedCause>;
    return { name: String(o.name ?? "Error"), message: String(o.message), stack: o.stack };
  }
  return { name: "Error", message: String(c) };
}

export function isErrorCode(x: unknown): x is ErrorCode {
  return typeof x === "string" && (ERROR_CODES as readonly string[]).includes(x);
}

/** An AppError that can be thrown and caught (and has a stack). */
export class AppFailure extends Error implements AppError {
  readonly code: ErrorCode;
  readonly severity: Severity;
  readonly title: string;
  readonly hint: string;
  readonly actions: ErrorAction[];
  readonly op?: OpName;
  override readonly cause?: SerializedCause;

  constructor(code: ErrorCode, extra: { op?: OpName; cause?: unknown } = {}) {
    const entry = CATALOGUE[code];
    super(entry.title);
    this.name = "AppFailure";
    this.code = code;
    this.severity = entry.severity;
    this.title = entry.title;
    this.hint = entry.hint;
    this.actions = [...entry.actions];
    this.op = extra.op;
    this.cause = serializeCause(extra.cause);
  }
}

export function appError(code: ErrorCode, extra: { op?: OpName; cause?: unknown } = {}): AppFailure {
  return new AppFailure(code, extra);
}

/** Map anything thrown to an AppError. No raw exception reaches the UI. */
export function toAppError(e: unknown, op?: OpName): AppFailure {
  if (e instanceof AppFailure) return e;
  if (e instanceof EngineError) return appError(e.code, { op: e.op ?? op, cause: e.cause });
  return appError("E_UNEXPECTED", { op, cause: e });
}
