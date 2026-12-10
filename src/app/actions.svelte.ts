// Everything the UI does to the engine. Components call these; they never
// talk to the engine directly. Every failure goes through `report()`.

import type { AppError, DocId, EncryptOptions, ErrorAction, OpName, RenderedPage } from "../contracts.ts";
import { appError, toAppError } from "../errors.ts";
import { runPipeline, type PipelineStep } from "../pipeline.ts";
import { zip } from "../zip.ts";
import { kb } from "../units.ts";
import { engine, onEngineCrash } from "./engine.ts";
import {
  activeDoc, addGridPages, boxCount, boxes, docs, files, grid, previews, removeGridPages, ui, type DocEntry,
} from "./state/docs.svelte.ts";
import { logger } from "./state/logs.svelte.ts";
import { job, pipeline, plan, settings } from "./state/pipeline.svelte.ts";
import { showError, showInfo, showSuccess } from "./state/toasts.svelte.ts";

// ---------------------------------------------------------------------------
// Panels, prompts and toast actions
// ---------------------------------------------------------------------------

export const panels = $state({ logs: false, settings: false });

export type PasswordReason = "locked" | "wrong" | "permission";
export const passwordPrompt = $state({ open: false, reason: "locked" as PasswordReason });

let passwordAnswer: ((pw: string | null) => void) | null = null;

function askPassword(reason: PasswordReason): Promise<string | null> {
  passwordPrompt.reason = reason;
  passwordPrompt.open = true;
  return new Promise((resolve) => (passwordAnswer = resolve));
}

/** Called by the dialog. The password goes straight to the waiting op and
 *  is never stored. */
export function answerPassword(pw: string | null): void {
  passwordPrompt.open = false;
  const fn = passwordAnswer;
  passwordAnswer = null;
  fn?.(pw);
}

let retry: (() => void) | null = null;

function report(e: unknown, op?: OpName, onRetry?: () => void): AppError {
  const err = toAppError(e, op);
  if (onRetry) retry = onRetry;
  showError(err);
  return err;
}

export function handleAction(a: ErrorAction): void {
  switch (a) {
    case "open-logs":
      panels.logs = true;
      break;
    case "reload":
      location.reload();
      break;
    case "retry":
      retry?.();
      break;
    case "open-report":
      document.getElementById("report")?.scrollIntoView({ behavior: "smooth" });
      break;
    case "show-matches":
      document.getElementById("canvasPanel")?.scrollIntoView({ behavior: "smooth" });
      break;
    case "enter-password":
      // The prompt is already open for the op that needs it.
      break;
  }
}

// ---------------------------------------------------------------------------
// Start-up and crash recovery
// ---------------------------------------------------------------------------

function browserName(): string {
  const ua = navigator.userAgent;
  if (/Firefox\//.test(ua)) return "firefox";
  if (/Chrome\//.test(ua)) return "chromium";
  if (/Safari\//.test(ua)) return "safari";
  return "other";
}

export const status = $state({ engine: "starting" as "starting" | "ready" | "failed" });

export async function start(): Promise<void> {
  logger.event({ evt: "app.start", app_version: __APP_VERSION__, browser: browserName() });
  onEngineCrash((e) => {
    for (const d of docs) d.status = "lost";
    for (const k of Object.keys(previews)) delete previews[k];
    job.result = null;
    job.running = false;
    retry = reopenAll;
    showError(e);
  });
  try {
    if (typeof WebAssembly === "undefined") throw appError("E_WASM_INIT");
    await engine.ping();
    status.engine = "ready";
  } catch (e) {
    status.engine = "failed";
    showError(e instanceof Error && "code" in e ? toAppError(e) : appError("E_WASM_INIT", { cause: e }));
  }
}

async function reopenAll(): Promise<void> {
  const lost = docs.filter((d) => d.status === "lost");
  for (const d of lost) {
    const file = files.get(d.id);
    removeDoc(d.id, false);
    if (file) await openFile(file);
  }
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export async function openFiles(list: FileList | File[]): Promise<void> {
  for (const f of Array.from(list)) await openFile(f);
}

async function openFile(file: File): Promise<void> {
  try {
    const info = await engine.load(new Uint8Array(await file.arrayBuffer()));
    const entry: DocEntry = { id: info.id, name: file.name, pages: info.pages, hasLayers: info.hasLayers, status: "ready" };
    files.set(info.id, file);
    if (info.needsPassword) {
      entry.status = "locked";
      docs.push(entry);
      await unlock(entry);
      return;
    }
    addDoc(entry);
  } catch (e) {
    report(e, undefined, () => void openFile(file));
  }
}

function addDoc(entry: DocEntry): void {
  docs.push(entry);
  addGridPages(entry);
  ui.activeId ??= entry.id;
  if (entry.hasLayers) {
    showInfo("This PDF has layers", 'Hidden layers can hold content you can\'t see here. Use "Flatten to images" to be safe.');
  }
}

/** Ask for the password and replace the locked doc with a decrypted one. */
async function unlock(entry: DocEntry): Promise<void> {
  let reason: PasswordReason = "locked";
  for (;;) {
    const pw = await askPassword(reason);
    if (pw === null) {
      removeDoc(entry.id);
      showInfo("Cancelled", "No password entered, so the file wasn't opened.");
      return;
    }
    try {
      const r = await engine.run({ op: "decrypt", inputs: [entry.id], options: { password: pw } });
      const out = r.outputs[0]!;
      const info = await engine.info(out);
      const file = files.get(entry.id);
      removeDoc(entry.id);
      if (file) files.set(out, file);
      addDoc({ ...entry, id: out, pages: info.pages, hasLayers: info.hasLayers, status: "ready" });
      return;
    } catch (e) {
      const err = toAppError(e, "decrypt");
      if (err.code === "E_PASSWORD_WRONG") reason = "wrong";
      // The user password opened it, but the owner blocked changes: only the
      // owner password can remove the protection.
      else if (err.code === "E_PERMISSION_DENIED") reason = "permission";
      else return void report(err);
      showError(err);
    }
  }
}

export function removeDoc(id: DocId, release = true): void {
  const i = docs.findIndex((d) => d.id === id);
  if (i === -1) return;
  docs.splice(i, 1);
  removeGridPages(id);
  delete boxes[id];
  const p = previews[id];
  delete previews[id];
  files.delete(id);
  if (release) {
    void engine.release(id).catch(() => {});
    if (p) void engine.release(p.id).catch(() => {});
  }
  if (ui.activeId === id) ui.activeId = docs[0]?.id ?? null;
}

/** Render a page for display. Failures are reported once per document, not
 *  per page, so a broken file doesn't flood the toasts. */
const renderFailed = new Set<DocId>();
export async function renderPage(id: DocId, page: number, scale: number): Promise<RenderedPage | null> {
  try {
    return await engine.render(id, page, scale);
  } catch (e) {
    const err = toAppError(e);
    // A crash is reported once by the crash handler, not by every render.
    if (err.code !== "E_WORKER_CRASH" && !renderFailed.has(id)) {
      renderFailed.add(id);
      report(err);
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// Redaction preview ("Apply redactions")
// ---------------------------------------------------------------------------

/** Burn the current boxes into a preview of the active doc. The original is
 *  untouched; export redacts it again with all boxes. */
export async function applyRedactions(): Promise<void> {
  const doc = activeDoc();
  if (!doc || job.running) return;
  const n = boxCount(doc.id);
  if (n === 0) return void showError(appError("E_NO_SELECTION"));
  job.running = true;
  job.op = "redact";
  try {
    const r = await engine.run({ op: "redact", inputs: [doc.id], options: { boxes: $state.snapshot(boxes[doc.id]), mode: "true" } });
    const old = previews[doc.id];
    const burned = Object.fromEntries(Object.entries(boxes[doc.id] ?? {}).map(([page, list]) => [page, list.length]));
    previews[doc.id] = { id: r.outputs[0]!, applied: n, burned };
    if (old) void engine.release(old.id);
    showSuccess(`Applied ${n} redaction${n === 1 ? "" : "s"}`, "What you see is now the redacted document. Draw more or export.");
  } catch (e) {
    report(e, "redact", () => void applyRedactions());
  } finally {
    job.running = false;
    job.op = null;
  }
}

// ---------------------------------------------------------------------------
// Running the pipeline
// ---------------------------------------------------------------------------

export interface Secrets {
  userPassword?: string;
  ownerPassword?: string;
}

const SUFFIX: Record<OpName, string> = {
  decrypt: "unlocked", merge: "merged", split: "split", redact: "redacted",
  rasterise: "flattened", compress: "compressed", encrypt: "encrypted", crop: "cropped", scrub: "scrubbed",
};

function stepsFor(inputs: DocId[], secrets: Secrets, decryptPassword: string): PipelineStep[] {
  const active = activeDoc();
  return pipeline.ops.map((op): PipelineStep => {
    switch (op) {
      case "redact":
        return {
          op,
          options: {
            boxes: $state.snapshot(boxes[active!.id] ?? {}),
            mode: settings.redact.mode,
            flatten: { dpi: settings.redact.flattenDpi, jpegQuality: 0.85 },
          },
        };
      case "merge":
        return {
          op,
          options: { pages: grid.filter((g) => inputs.includes(g.docId)).map((g) => ({ input: inputs.indexOf(g.docId), page: g.page, rotate: g.rotate })) },
        };
      case "split":
        return { op, options: $state.snapshot(settings.split) };
      case "rasterise":
        return { op, options: $state.snapshot(settings.rasterise) };
      case "compress":
        return { op, options: $state.snapshot(settings.compress) };
      case "encrypt":
        return {
          op,
          options: {
            ownerPassword: secrets.ownerPassword ?? "",
            userPassword: secrets.userPassword || undefined,
            permissions: [...settings.encrypt.permissions],
          } satisfies EncryptOptions,
        };
      case "decrypt":
        return { op, options: { password: decryptPassword } };
    }
  });
}

export async function runJob(secrets: Secrets = {}, decryptPassword = ""): Promise<void> {
  if (job.running) return;
  const p = plan();
  if (!p.ok) return void showError(appError(p.code));
  const ready = docs.filter((d) => d.status === "ready");
  const merging = pipeline.ops.includes("merge");
  const inputs = merging ? ready.map((d) => d.id) : ready.filter((d) => d.id === ui.activeId).map((d) => d.id);
  if (inputs.length === 0) return void showError(appError("E_NO_SELECTION"));
  const first = docs.find((d) => d.id === inputs[0])!;

  if (job.result) for (const id of job.result.outputs) void engine.release(id).catch(() => {});
  Object.assign(job, { running: true, progress: 0, op: p.steps[0]!.op, result: null, overridden: false });
  try {
    const r = await runPipeline(engine, inputs, stepsFor(inputs, secrets, decryptPassword), {
      onProgress: (x) => (job.progress = x),
      onStep: (s) => (job.op = s.op),
    });
    const stem = first.name.replace(/\.pdf$/i, "") + "-" + p.steps.map((s) => SUFFIX[s.op]).join("-");
    job.result = { outputs: r.outputs, reports: r.reports.map(({ op, report: rep }) => ({ op, report: rep })), ok: r.ok, stem };
    for (const s of r.reports) for (const w of s.report.warnings) showError(appError(w.code, { op: s.op }));
    if (!r.ok) {
      showError(appError("E_VERIFY_FAILED"));
      return;
    }
    await download();
  } catch (e) {
    const err = toAppError(e);
    if (err.code === "E_PERMISSION_DENIED" && pipeline.ops.includes("decrypt")) {
      job.running = false;
      const pw = await askPassword("permission");
      if (pw !== null) return runJob(secrets, pw);
      return;
    }
    // Retry must not keep passwords alive (SPEC §6.3): a job that needed
    // them sends the user back to the form instead of re-running.
    const needsSecrets = Boolean(secrets.userPassword || secrets.ownerPassword || decryptPassword);
    report(err, err.op, needsSecrets ? () => document.getElementById("exportBtn")?.focus() : () => void runJob());
  } finally {
    job.running = false;
    job.op = null;
  }
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

export const output = $state({ sha256: "", name: "", size: 0 });

/** File name of output `i` of `n`, zero-padded so they sort. */
function partName(stem: string, i: number, n: number): string {
  return n === 1 ? `${stem}.pdf` : `${stem}-part-${String(i + 1).padStart(String(n).length, "0")}.pdf`;
}

async function sha256(bytes: Uint8Array): Promise<string> {
  if (!crypto.subtle) return "unavailable";
  const d = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

function save(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Download the job's output: one PDF, or a zip when there are several. */
export async function download(): Promise<void> {
  const r = job.result;
  if (!r) return;
  try {
    const parts = await Promise.all(r.outputs.map((id) => engine.read(id)));
    let bytes: Uint8Array;
    let name: string;
    if (parts.length === 1) {
      bytes = parts[0]!;
      name = `${r.stem}.pdf`;
    } else {
      bytes = zip(parts.map((b, i) => ({ name: partName(r.stem, i, parts.length), bytes: b })));
      name = `${r.stem}.zip`;
    }
    Object.assign(output, { sha256: await sha256(bytes), name, size: bytes.length });
    save(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: parts.length === 1 ? "application/pdf" : "application/zip" }), name);
    logger.event({ evt: "download", size_kb: kb(bytes.length) });
    showSuccess(r.ok ? "Done: output verified and downloaded" : "Downloaded despite failed checks");
  } catch (e) {
    report(e, undefined, () => void download());
  }
}

/** Load the job's outputs as new documents, to keep working on them. */
export async function continueWithOutput(): Promise<void> {
  const r = job.result;
  if (!r) return;
  for (let i = 0; i < r.outputs.length; i++) {
    const bytes = await engine.read(r.outputs[i]!);
    const name = partName(r.stem, i, r.outputs.length);
    await openFile(new File([bytes as Uint8Array<ArrayBuffer>], name, { type: "application/pdf" }));
  }
}
