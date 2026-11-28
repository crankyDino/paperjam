// Shared Playwright helpers: open the built app from file:// while recording
// every network request and CSP violation.

import { expect, type Page, type Download } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const DIST = join(import.meta.dirname, "..", "..", "dist");
export const APP_URL = pathToFileURL(join(DIST, "index.html")).href;

/** Schemes a fully offline session may load. */
const LOCAL = /^(file|blob|data):/;

export interface Session {
  /** Every request that was not file:/blob:/data:. Must stay empty. */
  network: string[];
  /** CSP violations reported by the page. Must stay empty. */
  cspViolations: () => Promise<string[]>;
}

export async function openApp(page: Page, query = ""): Promise<Session> {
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
  await page.goto(APP_URL + query);
  return {
    network,
    cspViolations: () => page.evaluate(() => (window as unknown as { __csp: string[] }).__csp),
  };
}

/** Wait until the PDF engine has started (the app reports it is ready). */
export async function waitForEngine(page: Page): Promise<void> {
  await expect(page.locator("#status")).toContainText("Ready", { timeout: 30_000 });
}

export async function loadPdf(page: Page, bytes: Uint8Array, name = "doc.pdf"): Promise<void> {
  await page.locator("#fileInput").setInputFiles({ name, mimeType: "application/pdf", buffer: Buffer.from(bytes) });
  await expect(page.locator("#status")).toContainText(/Loaded/, { timeout: 30_000 });
}

/** Drag a box over `rect` (page space) on page `pageIndex`. */
export async function drawBox(page: Page, pageIndex: number, rect: [number, number, number, number]): Promise<void> {
  const overlay = page.locator("canvas.overlay").nth(pageIndex);
  await expect(overlay).toHaveAttribute("data-scale", /.+/);
  // Scroll the box itself into view first, then measure: scrolling after
  // measuring would move the target.
  await overlay.evaluate((el: HTMLCanvasElement, r) => {
    const k = el.getBoundingClientRect().height / el.height;
    const y = (r[1] * Number(el.dataset.scale) - Number(el.dataset.originY)) * k;
    el.closest(".canvas-panel, body")!.scrollTop += el.getBoundingClientRect().top + y - 100;
  }, rect);
  const toScreen = await overlay.evaluate((el: HTMLCanvasElement, r) => {
    const { scale, originX, originY } = el.dataset;
    const b = el.getBoundingClientRect();
    const k = b.width / el.width;
    const pt = (x: number, y: number) => [
      b.left + (x * Number(scale) - Number(originX)) * k,
      b.top + (y * Number(scale) - Number(originY)) * k,
    ];
    return [pt(r[0], r[1]), pt(r[2], r[3])];
  }, rect);
  const [[x0, y0], [x1, y1]] = toScreen as [[number, number], [number, number]];
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 5 });
  await page.mouse.up();
}

export async function downloadBytes(d: Download): Promise<Uint8Array> {
  return new Uint8Array(readFileSync((await d.path())!));
}
