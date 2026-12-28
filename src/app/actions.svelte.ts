// Everything the UI does to the engine. Components call these; they never
// talk to the engine directly. Every failure goes through `report()`.

import type { AppError, CropOptions, DocId, EncryptOptions, ErrorAction, ExportedImage, OpName, Rect, Report, RenderedPage } from "../contracts.ts";
import { appError, toAppError } from "../errors.ts";
import { rasteriseImageOptions, runPipeline, type PipelineResult, type PipelineStep } from "../pipeline.ts";
import { zip } from "../zip.ts";
import { kb } from "../units.ts";
import { engine, onEngineCrash } from "./engine.ts";
import {
  activeDoc, addGridPages, boxCount, boxes, clearMatchHighlights, crops, docs, files, grid, includeInDownload, matchHighlights, modeDocs, previews,
  removeGridPages, ui, type DocEntry,
} from "./state/docs.svelte.ts";
import { logger } from "./state/logs.svelte.ts";
import { app, type Mode } from "./state/mode.svelte.ts";
import { job, pipeline, plan, setMode, settings, type JobResult } from "./state/pipeline.svelte.ts";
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
  // Always set it, even to null: a stale callback from an earlier, unrelated
  // error must never fire just because this toast also happens to offer Retry.
  retry = onRetry ?? null;
  showError(err);
  return err;
}

/** Collect every `E_REDACT_LEAK` match location from this run's reports and
 *  point "Show matches" at `docId` (the file the boxes were drawn on, still
 *  open after the run). `docId` is null when the run touched more than one
 *  file (merge or Image mode batch), since there's then no single file to
 *  highlight on. */
function updateMatchHighlights(docId: DocId | null, reports: { op: OpName; report: Report }[]): void {
  const byPage: Record<number, Rect[]> = {};
  for (const s of reports) {
    for (const w of s.report.warnings) {
      if (w.code !== "E_REDACT_LEAK" || !w.matches) continue;
      for (const m of w.matches) (byPage[m.page] ??= []).push(...m.rects);
    }
  }
  if (docId && Object.keys(byPage).length) Object.assign(matchHighlights, { docId, rectsByPage: byPage });
  else clearMatchHighlights();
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
    case "show-matches": {
      if (matchHighlights.docId) {
        ui.activeId = matchHighlights.docId;
        const firstPage = Math.min(...Object.keys(matchHighlights.rectsByPage).map(Number)) + 1;
        queueMicrotask(() => document.querySelector(`[data-page-num="${firstPage}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" }));
      } else {
        document.getElementById("canvasPanel")?.scrollIntoView({ behavior: "smooth" });
      }
      break;
    }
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
    if (file) await openFile(file, d.mode);
  }
}

// ---------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------

export async function openFiles(list: FileList | File[]): Promise<void> {
  for (const f of Array.from(list)) await openFile(f);
}

async function openFile(file: File, mode: Mode = app.mode): Promise<void> {
  try {
    // Each mode takes only its own kind of file; the engine says which it got.
    const info = await engine.load(new Uint8Array(await file.arrayBuffer()), {
      accept: mode,
      layout: mode === "image" ? { keepMetadata: settings.imageOpen.keepMetadata } : undefined,
    });
    const entry: DocEntry = { id: info.id, name: file.name, pages: info.pages, hasLayers: info.hasLayers, status: "ready", mode };
    files.set(info.id, file);
    if (info.needsPassword) {
      entry.status = "locked";
      docs.push(entry);
      await unlock(entry);
      return;
    }
    addDoc(entry);
  } catch (e) {
    report(e, undefined, () => void openFile(file, mode));
  }
}

function addDoc(entry: DocEntry): void {
  docs.push(entry);
  addGridPages(entry);
  if (entry.mode === "image") includeInDownload[entry.id] = true;
  if (entry.mode === app.mode && !activeDoc()) ui.activeId = entry.id;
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
  delete crops[id];
  delete includeInDownload[id];
  if (matchHighlights.docId === id) clearMatchHighlights();
  const p = previews[id];
  delete previews[id];
  files.delete(id);
  if (release) {
    void engine.release(id).catch(() => {});
    if (p) void engine.release(p.id).catch(() => {});
  }
  if (ui.activeId === id) ui.activeId = modeDocs()[0]?.id ?? null;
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

/** Switch between PDF and Image mode. A finished job belongs to the mode it
 *  ran in, so its outputs are released first. */
export function switchMode(next: Mode): void {
  if (next === app.mode) return;
  if (job.running) return;
  releaseResult();
  job.result = null;
  Object.assign(output, { sha256: "", name: "", size: 0 });
  setMode(next);
}

/** Free the finished job's outputs. An output can be an input that is still
 *  open (PDF-mode Rasterise on its own runs no engine step), so open files
 *  are never released here. */
function releaseResult(): void {
  for (const id of job.result?.outputs ?? []) if (!docs.some((d) => d.id === id)) void engine.release(id).catch(() => {});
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
          options:
            app.mode === "image"
              ? // An image page is 1 pt per pixel, so 72 dpi keeps every pixel.
                { boxes: $state.snapshot(boxes[active!.id] ?? {}), mode: settings.imageRedact.mode, flatten: { dpi: 72, format: "png" } }
              : {
                  boxes: $state.snapshot(boxes[active!.id] ?? {}),
                  mode: settings.redact.mode,
                  flatten: { dpi: settings.redact.flattenDpi, jpegQuality: 0.85 },
                },
        };
      case "crop":
        return { op, options: { boxes: $state.snapshot(crops[active!.id] ?? {}), mode: settings.crop.mode } satisfies CropOptions };
      case "scrub":
        return { op, options: {} };
      case "merge":
        return {
          op,
          options: {
            pages: grid.filter((g) => inputs.includes(g.docId)).map((g) => ({ input: inputs.indexOf(g.docId), page: g.page, rotate: g.rotate })),
            layout: app.mode === "image" ? { ...settings.imageMerge } : undefined,
          },
        };
      case "split":
        return { op, options: $state.snapshot(settings.split) };
      case "rasterise":
        return { op, options: $state.snapshot(settings.rasterise) };
      case "compress":
        return {
          op,
          options:
            app.mode === "image"
              ? // No limit is a limit too big to bite, so every image is still re-encoded.
                { preset: "lossless", jpegQuality: settings.imageCompress.quality, maxImageSide: settings.imageCompress.maxSide || 100_000 }
              : $state.snapshot(settings.compress),
        };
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
  const ready = modeDocs().filter((d) => d.status === "ready");
  const merging = pipeline.ops.includes("merge");
  // Boxes belong to one file, so box-based ops run on the selected file.
  // Otherwise Image mode works through every open image.
  const batch = app.mode === "image" && !pipeline.ops.includes("crop") && !pipeline.ops.includes("redact");
  const inputs = merging || batch ? ready.map((d) => d.id) : ready.filter((d) => d.id === ui.activeId).map((d) => d.id);
  if (inputs.length === 0) return void showError(appError("E_NO_SELECTION"));
  const first = docs.find((d) => d.id === inputs[0])!;
  const stems = (merging ? [first] : inputs.map((id) => docs.find((d) => d.id === id)!)).map((d) => d.name.replace(/\.[a-z0-9]+$/i, ""));
  const mode = app.mode;
  // PDF-mode Rasterise is terminal (planPipeline allows nothing after it) and
  // hands back image files: the steps before it run in the engine, then
  // download() exports the result with exportImages (SPEC §6.4).
  const rasterising = mode === "pdf" && pipeline.ops.includes("rasterise");
  const steps = stepsFor(inputs, secrets, decryptPassword).filter((s) => !(rasterising && s.op === "rasterise"));

  releaseResult();
  Object.assign(job, { running: true, progress: 0, op: p.steps[0]!.op, result: null, overridden: false });
  try {
    const r: PipelineResult = steps.length
      ? await runPipeline(engine, inputs, steps, {
          onProgress: (x) => (job.progress = x),
          onStep: (s) => (job.op = s.op),
        })
      : { outputs: inputs, reports: [], ok: true };
    const suffix = p.steps.map((s) => SUFFIX[s.op]).join("-");
    const stem = first.name.replace(/\.[a-z0-9]+$/i, "") + "-" + suffix;
    // Image mode hands back image files unless the images were merged into a
    // PDF. PDF mode does when Rasterise is in the chain.
    const kind = rasterising || (mode === "image" && !merging) ? "images" : "pdf";
    job.result = {
      kind,
      images: rasterising ? rasteriseImageOptions($state.snapshot(settings.rasterise)) : kind === "images" ? { ...settings.imageExport } : undefined,
      stems,
      // Image mode runs each image on its own, so output i is input i.
      sources: mode === "image" && kind === "images" && r.outputs.length === inputs.length ? inputs : undefined,
      suffix,
      outputs: r.outputs,
      reports: r.reports.map(({ op, report: rep }) => ({ op, report: rep })),
      ok: r.ok,
      stem,
    };
    for (const s of r.reports) for (const w of s.report.warnings) showError(appError(w.code, { op: s.op }));
    updateMatchHighlights(inputs.length === 1 ? inputs[0]! : null, r.reports);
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

/** Part number `i` of `n`, zero-padded so they sort. */
const partNo = (i: number, n: number) => String(i + 1).padStart(String(n).length, "0");

/** File name of output `i` of `n`. */
function partName(stem: string, i: number, n: number): string {
  return n === 1 ? `${stem}.pdf` : `${stem}-part-${partNo(i, n)}.pdf`;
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

const MIME = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" } as const;

/** The job's image files, named after the files they came from (a split's
 *  parts after the one input, with their part number). Names that would
 *  repeat get a number, so a zip never holds two files of one name.
 *  `forDownload` leaves out Image mode images whose "include in download"
 *  tick is off; "Keep working on the output" gets them all. */
async function imageFiles(r: JobResult, forDownload = false): Promise<{ name: string; bytes: Uint8Array; ext: ExportedImage["ext"] }[]> {
  const files: { name: string; bytes: Uint8Array; ext: ExportedImage["ext"] }[] = [];
  const used = new Set<string>();
  const n = r.outputs.length;
  const parts = r.stems.length === 1 && n > 1;
  for (let i = 0; i < n; i++) {
    const source = r.sources?.[i];
    if (forDownload && source !== undefined && includeInDownload[source] === false) continue;
    const imgs = await engine.exportImages(r.outputs[i]!, { format: r.images!.format, quality: r.images!.quality, scale: r.images!.scale });
    const stem = parts ? `${r.stems[0]}-${r.suffix}-part-${partNo(i, n)}` : `${r.stems[i] ?? "image"}-${r.suffix}`;
    for (const img of imgs) {
      const base = `${stem}${imgs.length > 1 ? `-p${img.page + 1}` : ""}`;
      let name = `${base}.${img.ext}`;
      for (let n = 2; used.has(name); n++) name = `${base}-${n}.${img.ext}`;
      used.add(name);
      files.push({ name, bytes: img.bytes, ext: img.ext });
    }
  }
  return files;
}

/** Download the job's output: one file, or a zip when there are several. */
export async function download(): Promise<void> {
  const r = job.result;
  if (!r) return;
  try {
    let bytes: Uint8Array;
    let name: string;
    let type: string;
    if (r.kind === "images") {
      const made = await imageFiles(r, true);
      // Every image was unticked: say so rather than save an empty zip.
      if (made.length === 0) return void showError(appError("E_NO_SELECTION"));
      if (made.length === 1) {
        ({ bytes, name } = made[0]!);
        type = MIME[made[0]!.ext];
      } else {
        bytes = zip(made.map((f) => ({ name: f.name, bytes: f.bytes })));
        name = `${r.stem}.zip`;
        type = "application/zip";
      }
    } else {
      const parts = await Promise.all(r.outputs.map((id) => engine.read(id)));
      if (parts.length === 1) {
        bytes = parts[0]!;
        name = `${r.stem}.pdf`;
        type = "application/pdf";
      } else {
        bytes = zip(parts.map((b, i) => ({ name: partName(r.stem, i, parts.length), bytes: b })));
        name = `${r.stem}.zip`;
        type = "application/zip";
      }
    }
    Object.assign(output, { sha256: await sha256(bytes), name, size: bytes.length });
    save(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }), name);
    logger.event({ evt: "download", size_kb: kb(bytes.length) });
    showSuccess(r.ok ? "Done: output verified and downloaded" : "Downloaded despite failed checks");
  } catch (e) {
    report(e, undefined, () => void download());
  }
}

/** Load the job's outputs as new documents, to keep working on them.
 *  Image files stay in Image mode. A PDF made from images moves to PDF mode. */
export async function continueWithOutput(): Promise<void> {
  const r = job.result;
  if (!r) return;
  try {
    if (r.kind === "images") {
      for (const f of await imageFiles(r)) await openFile(new File([f.bytes as Uint8Array<ArrayBuffer>], f.name, { type: MIME[f.ext] }), "image");
      // PDF-mode Rasterise made these: show them where they were opened.
      if (app.mode !== "image") switchMode("image");
      return;
    }
    const target: Mode = "pdf";
    for (let i = 0; i < r.outputs.length; i++) {
      const bytes = await engine.read(r.outputs[i]!);
      const name = partName(r.stem, i, r.outputs.length);
      await openFile(new File([bytes as Uint8Array<ArrayBuffer>], name, { type: "application/pdf" }), target);
    }
    if (app.mode !== target) switchMode(target);
  } catch (e) {
    report(e, undefined, () => void continueWithOutput());
  }
}
