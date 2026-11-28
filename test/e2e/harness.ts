// Shared Playwright helpers: open the built app from file:// while recording
// every network request and CSP violation.

import { expect, type Download, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DIST = join(import.meta.dirname, "..", "..", "dist");
/** Same app, built with `--mode e2e`: adds fault-injection hooks. */
export const DIST_E2E = join(import.meta.dirname, "..", "..", "dist-e2e");

/** Schemes a fully offline session may load. */
const LOCAL = /^(file|blob|data):/;

export interface Session {
  /** Every request that was not file:/blob:/data:. Must stay empty. */
  network: string[];
  /** CSP violations reported by the page. Must stay empty. */
  cspViolations: () => Promise<string[]>;
}

export async function openApp(page: Page, opts: { e2e?: boolean; waitForEngine?: boolean } = {}): Promise<Session> {
  const network: string[] = [];
  page.on("request", (r) => {
    if (!LOCAL.test(r.url())) network.push(r.url());
  });
  await page.addInitScript(() => {
    const w = window as unknown as { __csp: string[] };
    w.__csp = [];
    document.addEventListener("securitypolicyviolation", (e) => {
      w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  await page.goto(pathToFileURL(join(opts.e2e ? DIST_E2E : DIST, "index.html")).href);
  if (opts.waitForEngine !== false) await waitForEngine(page);
  return {
    network,
    cspViolations: () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp),
  };
}

/** Wait until the PDF engine has started (the app reports it is ready). */
export async function waitForEngine(page: Page): Promise<void> {
  await expect(page.locator("#status")).toContainText("Ready", { timeout: 30_000 });
}

export const fileList = (page: Page) => page.getByRole("list", { name: "Open files" });

/** Open a PDF through the file picker and wait until it's listed. */
export async function loadPdf(page: Page, bytes: Uint8Array, name = "doc.pdf", opts: { locked?: boolean } = {}): Promise<void> {
  await page.locator("#fileInput").setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(bytes) });
  if (opts.locked) return;
  await expect(fileList(page)).toContainText(name);
}

export async function loadPdfs(page: Page, files: { name: string; bytes: Uint8Array }[]): Promise<void> {
  await page.locator("#fileInput").setInputFiles(files.map((f) => ({ name: f.name, mimeType: "application/pdf", buffer: Buffer.from(f.bytes) })));
  for (const f of files) await expect(fileList(page)).toContainText(f.name);
}

/** Page-space rect → viewport points over page `pageIndex`'s overlay. */
async function screenRect(page: Page, pageIndex: number, rect: [number, number, number, number]) {
  const overlay = page.locator("canvas.overlay").nth(pageIndex);
  // On narrow layouts the document sits below the controls: bring it into
  // view so the page renders (pages render lazily).
  await overlay.scrollIntoViewIfNeeded();
  await expect(overlay).toHaveAttribute("data-scale", /.+/, { timeout: 15_000 });
  // Scroll the box itself into view first, then measure: scrolling after
  // measuring would move the target.
  await overlay.evaluate((el: HTMLCanvasElement, r) => {
    const panel = document.getElementById("canvasPanel")!;
    panel.scrollIntoView({ block: "start" });
    const k = el.getBoundingClientRect().height / el.height;
    const y = (r[1] * Number(el.dataset.scale) - Number(el.dataset.originY)) * k;
    panel.scrollTop += el.getBoundingClientRect().top + y - panel.getBoundingClientRect().top - 100;
  }, rect);
  return (await overlay.evaluate((el: HTMLCanvasElement, r) => {
    const { scale, originX, originY } = el.dataset;
    const b = el.getBoundingClientRect();
    const k = b.width / el.width;
    const pt = (x: number, y: number) => [b.left + (x * Number(scale) - Number(originX)) * k, b.top + (y * Number(scale) - Number(originY)) * k];
    return [pt(r[0], r[1]), pt(r[2], r[3])];
  }, rect)) as [[number, number], [number, number]];
}

/** Drag a box over `rect` (page space) on page `pageIndex`. */
export async function drawBox(page: Page, pageIndex: number, rect: [number, number, number, number]): Promise<void> {
  const [[x0, y0], [x1, y1]] = await screenRect(page, pageIndex, rect);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 5 });
  await page.mouse.up();
}

/** Click the centre of `rect` (page space). */
export async function clickAt(page: Page, pageIndex: number, rect: [number, number, number, number]): Promise<void> {
  const [[x0, y0], [x1, y1]] = await screenRect(page, pageIndex, rect);
  await page.mouse.click((x0 + x1) / 2, (y0 + y1) / 2);
}

/** Touch-drag (pointerType "touch") over `rect`. */
export async function touchDrag(page: Page, pageIndex: number, rect: [number, number, number, number]): Promise<void> {
  const [[x0, y0], [x1, y1]] = await screenRect(page, pageIndex, rect);
  const overlay = page.locator("canvas.overlay").nth(pageIndex);
  const ev = (type: string, x: number, y: number) =>
    overlay.dispatchEvent(type, { pointerType: "touch", pointerId: 7, isPrimary: true, clientX: x, clientY: y, button: 0, buttons: 1 });
  await ev("pointerdown", x0, y0);
  await ev("pointermove", x1, y1);
  await ev("pointerup", x1, y1);
}

export async function downloadBytes(d: Download): Promise<Uint8Array> {
  return new Uint8Array(readFileSync((await d.path())!));
}

/** Set the chosen operations to exactly `labels` (toggle buttons). */
export async function chooseOps(page: Page, labels: string[]): Promise<void> {
  const group = page.getByRole("group", { name: "Operations" });
  for (const b of await group.getByRole("button").all()) {
    const name = (await b.getAttribute("data-op-label"))!;
    const on = (await b.getAttribute("aria-pressed")) === "true";
    if (on !== labels.includes(name)) await b.click();
  }
}

/** Click Run and wait for the download. */
export async function runAndDownload(page: Page): Promise<{ bytes: Uint8Array; name: string }> {
  const dl = page.waitForEvent("download", { timeout: 60_000 });
  await page.locator("#exportBtn").click();
  const d = await dl;
  return { bytes: await downloadBytes(d), name: d.suggestedFilename() };
}

export const toast = (page: Page, text: string | RegExp) => page.locator("[data-toast]").filter({ hasText: text });
