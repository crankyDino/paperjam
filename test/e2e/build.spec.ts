// Step 1: the built single file runs from file:// under the target CSP
// (SPEC §0 checks C2–C4, §4.2, §9 security rows).

import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { SECRET, boxesFor, fixtures } from "../fixtures.ts";
import { popplerText } from "../oracles.ts";
import { DIST, drawBox, loadPdf, openApp, runAndDownload } from "./harness.ts";

const html = () => readFileSync(join(DIST, "index.html"), "utf8");
const csp = () => /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html())![1]!;
const directive = (name: string) => csp().split(";").map((d) => d.trim()).find((d) => d.startsWith(name + " "))!;
const hash = (body: string) => `'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`;
const bodies = (tag: string) =>
  [...html().matchAll(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "gi"))].map((m) => m[1]!).filter(Boolean);

test.describe("built file (static)", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "file checks are browser-independent");

  test("CSP matches the SPEC §4.2 target", () => {
    expect(directive("default-src")).toBe("default-src 'none'");
    expect(directive("connect-src")).toBe("connect-src 'none'");
    expect(directive("img-src")).toBe("img-src 'self' blob: data:");
    expect(directive("worker-src")).toBe("worker-src 'self' blob:");
    expect(csp()).not.toContain("'unsafe-eval'");
    expect(csp()).not.toContain("'unsafe-inline'");
    expect(directive("script-src")).toContain("'wasm-unsafe-eval'");
  });

  test("every inline script and style is allowed by hash", () => {
    const scripts = bodies("script");
    const styles = bodies("style");
    expect(scripts.length).toBeGreaterThan(0);
    for (const s of scripts) expect(directive("script-src")).toContain(hash(s));
    for (const s of styles) expect(directive("style-src")).toContain(hash(s));
  });

  test("the release build has no test hooks", () => {
    expect(html()).not.toContain("__paperjam");
    expect(html()).not.toContain("simulated worker crash");
  });

  test("dist is one page plus SHA256SUMS, and the sums match", () => {
    expect(readdirSync(DIST).sort()).toEqual(["SHA256SUMS", "index.html"]);
    const lines = readFileSync(join(DIST, "SHA256SUMS"), "utf8").trim().split("\n");
    for (const line of lines) {
      const [sum, file] = line.split(/\s+/);
      expect(createHash("sha256").update(readFileSync(join(DIST, file!))).digest("hex")).toBe(sum);
    }
  });
});

test("opens from file://, starts the PDF engine in a worker, no CSP violations", async ({ page }) => {
  const s = await openApp(page);
  await expect(page.locator("#dropzone")).toBeVisible();
  expect(await s.cspViolations()).toEqual([]);
});

test("no <style> elements are injected at runtime", async ({ page }) => {
  await openApp(page);
  expect(await page.locator("style").count()).toBe(bodies("style").length);
});

test("a full load → redact → export session makes zero network requests", async ({ page }) => {
  const s = await openApp(page);
  const bytes = fixtures.plain!();
  await loadPdf(page, bytes);
  await drawBox(page, 0, boxesFor(bytes, 0, SECRET)[0]!);
  await page.locator("#redactBtn").click();
  const { bytes: out } = await runAndDownload(page);
  const text = popplerText(out);
  expect(text).not.toContain(SECRET);
  expect(text).toContain("Public intro");
  expect(s.network).toEqual([]);
  expect(await s.cspViolations()).toEqual([]);
});

test("the app fills the whole window, with no unstyled page background showing", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await openApp(page);
  const root = await page.locator("#app > div").boundingBox();
  expect(root!.height).toBe(1000);
  const bg = (sel: string) => page.locator(sel).evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(await bg("body")).toBe(await bg("#app > div"));
});
