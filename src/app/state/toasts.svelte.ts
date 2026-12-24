// Toasts and the fatal dialog (SPEC §8.3).

import type { AppError, ErrorAction } from "../../contracts.ts";

export type ToastKind = "error" | "warn" | "info" | "success";

export interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  hint: string;
  actions: ErrorAction[];
  /** Diagnostic line for "Details" (code + op only). */
  details?: string;
}

export const toasts: Toast[] = $state([]);
export const fatal: { error: AppError | null } = $state({ error: null });

let nextId = 1;

/** How long each kind stays before it dismisses itself (SPEC §8.3). */
const AUTO_DISMISS_MS: Record<ToastKind, number> = {
  success: 15_000,
  info: 5_000,
  warn: 45_000,
  error: 80_000,
};

export function dismiss(id: number): void {
  const i = toasts.findIndex((t) => t.id === id);
  if (i !== -1) toasts.splice(i, 1);
}

function push(t: Omit<Toast, "id">): number {
  const id = nextId++;
  toasts.push({ id, ...t });
  setTimeout(() => dismiss(id), AUTO_DISMISS_MS[t.kind]);
  return id;
}

export function showError(e: AppError): void {
  if (e.severity === "fatal") {
    fatal.error = e;
    return;
  }
  const kind: ToastKind = e.severity === "info" ? "info" : e.severity === "warn" ? "warn" : "error";
  push({ kind, title: e.title, hint: e.hint, actions: e.actions, details: `code=${e.code}${e.op ? ` op=${e.op}` : ""}` });
}

export function showSuccess(title: string, hint = ""): void {
  push({ kind: "success", title, hint, actions: [] });
}

export function showInfo(title: string, hint = ""): void {
  push({ kind: "info", title, hint, actions: [] });
}
