// UI: load a PDF, draw boxes, apply redactions, export + verify.
// All PDF work goes through engine.ts; this file only deals with the DOM.

import { PasswordRequiredError, RedactionSession, verify } from "./engine.ts";
import type { Box, ExportMode, Rect, RenderedPage, VerifyReport } from "./types.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const fileInput = $<HTMLInputElement>("fileInput");
const canvasPanel = $<HTMLDivElement>("canvasPanel");
const emptyState = $<HTMLDivElement>("emptyState");
const dropzone = $<HTMLDivElement>("dropzone");
const pagesDiv = $<HTMLDivElement>("pages");
const redactBtn = $<HTMLButtonElement>("redactBtn");
const exportBtn = $<HTMLButtonElement>("exportBtn");
const pageJumpInput = $<HTMLInputElement>("pageJumpInput");
const statusEl = $<HTMLDivElement>("status");
const stepCard1 = $<HTMLDivElement>("stepCard1");
const stepCard2 = $<HTMLDivElement>("stepCard2");
const qualityGroup = $<HTMLDivElement>("qualityGroup");
const exportReport = $<HTMLDivElement>("exportReport");
const reportChecks = $<HTMLUListElement>("reportChecks");
const reportWarnings = $<HTMLUListElement>("reportWarnings");
const downloadAnywayBtn = $<HTMLButtonElement>("downloadAnywayBtn");
const layoutEl = document.querySelector(".layout") as HTMLDivElement;
const sidebarToggle = $<HTMLButtonElement>("sidebarToggle");
const sidebarBackdrop = $<HTMLDivElement>("sidebarBackdrop");
const drawToggle = $<HTMLButtonElement>("drawToggle");

/** On-screen render scale (pixels per point), sharper on high-DPI screens. */
const SCREEN_SCALE = 1.5 * Math.min(window.devicePixelRatio || 1, 2);

const QUALITY_PRESETS = {
  best: { scale: 2.5, jpegQuality: 0.92 },
  balanced: { scale: 1.8, jpegQuality: 0.85 },
  small: { scale: 1.3, jpegQuality: 0.7 },
} as const;

interface PageView {
  index: number;
  canvas: HTMLCanvasElement;
  overlay: HTMLCanvasElement;
  octx: CanvasRenderingContext2D;
  /** Geometry of the current render, for page <-> pixel conversion. */
  geom: Pick<RenderedPage, "scale" | "originX" | "originY">;
  boxes: Box[];
}

let session: RedactionSession | null = null;
let pages: PageView[] = [];
let fileBaseName = "document";
/** Text that was under applied boxes, for "still appears elsewhere" warnings. */
let redactedStrings: string[] = [];
let busy = false;

function setStatus(msg: string, isError = false) {
  statusEl.textContent = msg;
  statusEl.classList.toggle("error", isError);
}

window.addEventListener("error", (e) => setStatus("Script error: " + e.message, true));
window.addEventListener("unhandledrejection", (e) => setStatus("Error: " + String(e.reason?.message ?? e.reason), true));

const nextFrame = () => new Promise<void>((r) => setTimeout(r, 0));

// ---------- Sidebar drawer + touch mode (narrow viewports) ----------

function setSidebarOpen(open: boolean) {
  layoutEl.classList.toggle("sidebar-open", open);
  sidebarToggle.setAttribute("aria-expanded", String(open));
}
sidebarToggle.addEventListener("click", () => setSidebarOpen(!layoutEl.classList.contains("sidebar-open")));
sidebarBackdrop.addEventListener("click", () => setSidebarOpen(false));
window.addEventListener("resize", () => {
  if (window.innerWidth > 860) setSidebarOpen(false);
});

drawToggle.addEventListener("click", () => {
  const draw = !document.body.classList.toggle("scroll-mode");
  drawToggle.setAttribute("aria-pressed", String(draw));
  drawToggle.textContent = draw ? "Touch: Draw" : "Touch: Scroll";
});

// ---------- File selection ----------

dropzone.addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => {
  const file = fileInput.files?.[0];
  if (file) void handleFile(file);
  fileInput.value = "";
});

for (const evt of ["dragenter", "dragover"] as const) {
  canvasPanel.addEventListener(evt, (e) => {
    if (session) return;
    e.preventDefault();
    canvasPanel.classList.add("drag-over");
  });
}
for (const evt of ["dragleave", "drop"] as const) {
  canvasPanel.addEventListener(evt, (e) => {
    if (session) return;
    e.preventDefault();
    canvasPanel.classList.remove("drag-over");
  });
}
canvasPanel.addEventListener("drop", (e) => {
  if (session) return;
  const file = e.dataTransfer?.files?.[0];
  if (file) void handleFile(file);
});

async function handleFile(file: File) {
  if (busy) return;
  if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
    setStatus(`That file does not look like a PDF (${file.type || "unknown type"}). Please choose a .pdf file.`, true);
    return;
  }
  setSidebarOpen(false);
  busy = true;
  try {
    await loadPdf(file);
  } catch (err) {
    setStatus("Failed to load PDF: " + (err as Error).message, true);
    console.error(err);
  } finally {
    busy = false;
  }
}

function openWithPassword(bytes: Uint8Array): RedactionSession | null {
  let password: string | undefined;
  for (;;) {
    try {
      return RedactionSession.open(bytes, password);
    } catch (err) {
      if (!(err instanceof PasswordRequiredError)) throw err;
      const answer = window.prompt(
        password === undefined
          ? "This PDF is password protected. Enter its password:"
          : "Wrong password. Try again:",
      );
      if (answer === null) return null;
      password = answer;
    }
  }
}

async function loadPdf(file: File) {
  setStatus("Opening PDF…");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const next = openWithPassword(bytes);
  if (!next) {
    setStatus("Cancelled: no password entered.");
    return;
  }

  session?.destroy();
  session = next;
  pages = [];
  redactedStrings = [];
  fileBaseName = file.name.replace(/\.pdf$/i, "") || "document";
  pagesDiv.replaceChildren();
  emptyState.style.display = "none";
  exportReport.classList.remove("show");
  stepCard1.classList.remove("done");
  stepCard2.classList.remove("done");
  redactBtn.disabled = true;
  exportBtn.disabled = true;
  pageJumpInput.disabled = true;
  pageJumpInput.value = "";

  const n = session.pageCount;
  for (let i = 0; i < n; i++) {
    setStatus(`Rendering page ${i + 1} of ${n}…`);
    await nextFrame();
    pages.push(createPageView(i, n));
  }

  canvasPanel.classList.remove("drag-over");
  redactBtn.disabled = false;
  exportBtn.disabled = false;
  pageJumpInput.disabled = false;
  pageJumpInput.max = String(n);
  setStatus(
    session.hasHiddenLayers()
      ? "Loaded. Warning: this PDF has layers, and hidden layers can hold content you can't see here. Use “Flatten to images” to be safe."
      : `Loaded ${n} page${n === 1 ? "" : "s"}. Draw boxes over anything you want removed.`,
    session.hasHiddenLayers(),
  );
}

// ---------- Page views and drawing ----------

function createPageView(index: number, total: number): PageView {
  const wrap = document.createElement("div");
  wrap.className = "page-wrap";
  wrap.dataset.pageNum = String(index + 1);

  const label = document.createElement("div");
  label.className = "page-label";
  label.textContent = `Page ${index + 1} of ${total}`;
  wrap.appendChild(label);

  const stack = document.createElement("div");
  stack.className = "canvas-stack";
  const canvas = document.createElement("canvas");
  const overlay = document.createElement("canvas");
  overlay.className = "overlay";
  stack.append(canvas, overlay);
  wrap.appendChild(stack);
  pagesDiv.appendChild(wrap);

  const pv: PageView = {
    index,
    canvas,
    overlay,
    octx: overlay.getContext("2d")!,
    geom: { scale: SCREEN_SCALE, originX: 0, originY: 0 },
    boxes: [],
  };
  paint(pv);
  attachDrawing(pv);
  return pv;
}

/** (Re-)render a page from the document into its canvas. */
function paint(pv: PageView) {
  const r = session!.render(pv.index, SCREEN_SCALE);
  for (const c of [pv.canvas, pv.overlay]) {
    c.width = r.width;
    c.height = r.height;
  }
  pv.canvas.getContext("2d")!.putImageData(new ImageData(r.rgba as Uint8ClampedArray<ArrayBuffer>, r.width, r.height), 0, 0);
  pv.geom = { scale: r.scale, originX: r.originX, originY: r.originY };
  // Page-space geometry, so tests (and tools) can map page points to pixels.
  Object.assign(pv.overlay.dataset, { scale: String(r.scale), originX: String(r.originX), originY: String(r.originY) });
  drawOverlay(pv);
}

/** Pointer event → page-space point. */
function toPage(pv: PageView, e: PointerEvent): [number, number] {
  const rect = pv.overlay.getBoundingClientRect();
  const px = ((e.clientX - rect.left) * pv.overlay.width) / rect.width;
  const py = ((e.clientY - rect.top) * pv.overlay.height) / rect.height;
  const cx = Math.min(Math.max(px, 0), pv.overlay.width);
  const cy = Math.min(Math.max(py, 0), pv.overlay.height);
  return [(cx + pv.geom.originX) / pv.geom.scale, (cy + pv.geom.originY) / pv.geom.scale];
}

function toPixels(pv: PageView, r: Rect): [number, number, number, number] {
  const { scale, originX, originY } = pv.geom;
  return [r[0] * scale - originX, r[1] * scale - originY, (r[2] - r[0]) * scale, (r[3] - r[1]) * scale];
}

const PREVIEW_FILL = "rgba(220, 38, 38, 0.35)";
const PREVIEW_STROKE = "rgba(220, 38, 38, 0.9)";

function drawRect(pv: PageView, r: Rect) {
  const [x, y, w, h] = toPixels(pv, r);
  pv.octx.fillStyle = PREVIEW_FILL;
  pv.octx.strokeStyle = PREVIEW_STROKE;
  pv.octx.lineWidth = 1.5;
  pv.octx.fillRect(x, y, w, h);
  pv.octx.strokeRect(x, y, w, h);
}

function drawOverlay(pv: PageView) {
  pv.octx.clearRect(0, 0, pv.overlay.width, pv.overlay.height);
  // Applied boxes are already black in the page itself; nothing to draw.
  for (const b of pv.boxes) if (!b.burned) drawRect(pv, b.rect);
}

function normRect(a: [number, number], b: [number, number]): Rect {
  return [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
}

function attachDrawing(pv: PageView) {
  let start: [number, number] | null = null;
  const ignore = (e: PointerEvent) =>
    busy || (e.pointerType === "touch" && document.body.classList.contains("scroll-mode")) || (e.pointerType === "mouse" && e.button !== 0);

  pv.overlay.addEventListener("pointerdown", (e) => {
    if (ignore(e)) return;
    const [x, y] = toPage(pv, e);
    const hit = pv.boxes.findIndex((b) => !b.burned && x >= b.rect[0] && x <= b.rect[2] && y >= b.rect[1] && y <= b.rect[3]);
    if (hit !== -1) {
      pv.boxes.splice(hit, 1);
      drawOverlay(pv);
      return;
    }
    start = [x, y];
    pv.overlay.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  pv.overlay.addEventListener("pointermove", (e) => {
    if (!start) return;
    drawOverlay(pv);
    drawRect(pv, normRect(start, toPage(pv, e)));
  });

  const finish = (e: PointerEvent) => {
    if (!start) return;
    const r = normRect(start, toPage(pv, e));
    start = null;
    // Ignore accidental clicks: at least ~2pt in each direction.
    if (r[2] - r[0] > 2 && r[3] - r[1] > 2) pv.boxes.push({ rect: r, burned: false });
    drawOverlay(pv);
  };
  pv.overlay.addEventListener("pointerup", finish);
  pv.overlay.addEventListener("pointercancel", () => {
    start = null;
    drawOverlay(pv);
  });
}

pageJumpInput.addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const target = parseInt(pageJumpInput.value, 10);
  if (!target || target < 1 || target > pages.length) {
    setStatus(`Enter a page number between 1 and ${pages.length}.`, true);
    return;
  }
  pagesDiv.querySelector(`.page-wrap[data-page-num="${target}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  setStatus(`Jumped to page ${target}.`);
});

// ---------- Step 1: apply ----------

/** Apply every not-yet-applied box to the document. Returns how many. */
async function applyPending(): Promise<number> {
  let count = 0;
  for (const pv of pages) {
    const pending = pv.boxes.filter((b) => !b.burned);
    if (pending.length === 0) continue;
    setStatus(`Redacting page ${pv.index + 1}…`);
    await nextFrame();
    const rects = pending.map((b) => b.rect);
    redactedStrings.push(...session!.textInside(pv.index, rects));
    session!.applyRedactions(pv.index, rects);
    for (const b of pending) b.burned = true;
    count += pending.length;
    paint(pv);
  }
  return count;
}

redactBtn.addEventListener("click", async () => {
  if (!session || busy) return;
  busy = true;
  try {
    const n = await applyPending();
    stepCard1.classList.add("done");
    setStatus(
      n === 0
        ? "No new boxes to apply. Draw boxes, then apply again."
        : `Applied ${n} redaction${n === 1 ? "" : "s"}. What you see is now the redacted document. Draw more or export.`,
    );
  } catch (err) {
    setStatus("Redaction failed: " + (err as Error).message, true);
    console.error(err);
  } finally {
    busy = false;
  }
});

// ---------- Step 2: export + verify ----------

const exportModeRadios = document.querySelectorAll<HTMLInputElement>('input[name="exportMode"]');
const selectedMode = (): ExportMode =>
  (document.querySelector<HTMLInputElement>('input[name="exportMode"]:checked')?.value as ExportMode) ?? "true";
for (const r of exportModeRadios) {
  r.addEventListener("change", () => qualityGroup.classList.toggle("export-hidden", selectedMode() !== "flatten"));
}

function selectedQuality() {
  const key = document.querySelector<HTMLInputElement>('input[name="exportQuality"]:checked')?.value;
  return QUALITY_PRESETS[(key as keyof typeof QUALITY_PRESETS) ?? "balanced"] ?? QUALITY_PRESETS.balanced;
}

let pendingDownload: Blob | null = null;

function download(blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${fileBaseName}-redacted.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function li(cls: string, mark: string, title: string, detail?: string): HTMLLIElement {
  // textContent only: strings here can come from the PDF itself.
  const el = document.createElement("li");
  el.className = cls;
  const m = document.createElement("span");
  m.className = "mark";
  m.textContent = mark;
  el.append(m, document.createTextNode(title));
  if (detail) {
    const d = document.createElement("span");
    d.className = "detail";
    d.textContent = detail;
    el.appendChild(d);
  }
  return el;
}

function showReport(report: VerifyReport) {
  reportChecks.replaceChildren(...report.checks.map((c) => li(c.ok ? "ok" : "bad", c.ok ? "✓" : "✗", c.name, c.detail)));
  reportWarnings.replaceChildren(...report.warnings.map((w) => li("", "!", w)));
  downloadAnywayBtn.classList.toggle("show", !report.ok);
  exportReport.classList.add("show");
}

exportBtn.addEventListener("click", async () => {
  if (!session || busy) return;
  busy = true;
  exportBtn.disabled = true;
  exportReport.classList.remove("show");
  pendingDownload = null;
  try {
    await applyPending();
    const mode = selectedMode();
    setStatus(mode === "true" ? "Building redacted PDF…" : "Rendering pages to images…");
    await nextFrame();
    const q = selectedQuality();
    const out = mode === "true" ? session.exportTrue() : session.exportFlatten(q.scale, q.jpegQuality);

    setStatus("Verifying the exported file…");
    await nextFrame();
    const boxes = new Map<number, Rect[]>();
    for (const pv of pages) if (pv.boxes.length) boxes.set(pv.index, pv.boxes.map((b) => b.rect));
    const report = verify({ output: out, mode, boxes, redactedStrings, expectedPageCount: session.pageCount });
    showReport(report);

    const blob = new Blob([out as Uint8Array<ArrayBuffer>], { type: "application/pdf" });
    if (report.ok) {
      download(blob);
      stepCard2.classList.add("done");
      setStatus(
        report.warnings.length
          ? "Downloaded and verified, with warnings. Read them below before sharing."
          : "Downloaded and verified: nothing under your boxes survived.",
      );
    } else {
      pendingDownload = blob;
      setStatus("Verification FAILED. The file was not downloaded. See the report below.", true);
    }
  } catch (err) {
    setStatus("Export failed: " + (err as Error).message, true);
    console.error(err);
  } finally {
    busy = false;
    exportBtn.disabled = false;
  }
});

downloadAnywayBtn.addEventListener("click", () => {
  if (!pendingDownload) return;
  if (window.confirm("Verification failed. The file may still contain what you tried to remove. Download it anyway?")) {
    download(pendingDownload);
  }
});

setStatus("Ready. Choose a PDF to begin.");
