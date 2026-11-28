// Step 3 (UI side): crash recovery, logs panel, settings, global capture.
// Uses the e2e build (dist-e2e) for fault injection.

import { expect, test } from "@playwright/test";
import { fixtures } from "../fixtures.ts";
import { downloadBytes, fileList, loadPdf, openApp, toast } from "./harness.ts";

const LOGFMT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z level=(event|warn|error|debug)( [a-z_]+=("([^"\\]|\\.)*"|[^\s"]+))*$/;

test("a worker crash: toast with Retry + Open logs, files kept and re-openable", async ({ page }) => {
  await openApp(page, { e2e: true });
  await loadPdf(page, fixtures.multiPage!(), "report.pdf");
  await page.evaluate(() => (window as unknown as { __paperjam: { crashEngine(): void } }).__paperjam.crashEngine());
  const t = toast(page, "The engine stopped unexpectedly");
  await expect(t).toContainText("Your files are safe on your device. Re-open them and retry");
  await expect(t.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(t.getByRole("button", { name: "Open logs" })).toBeVisible();
  await expect(fileList(page)).toContainText("report.pdf");
  await expect(fileList(page).getByRole("button", { name: "Re-open" })).toBeVisible();

  await t.getByRole("button", { name: "Retry" }).click();
  await expect(fileList(page).getByRole("button", { name: "Re-open" })).toHaveCount(0);
  await expect(fileList(page)).toContainText("report.pdf · 2 pages");
  await expect(page.locator("canvas.overlay").first()).toHaveAttribute("data-scale", /.+/);
});

test("logs panel: filter, download a .log of logfmt lines with no file names", async ({ page }) => {
  await openApp(page, { e2e: true });
  await loadPdf(page, fixtures.plain!(), "Confidential-Name.pdf");
  await page.locator("#fileInput").setInputFiles({ name: "bad.pdf", mimeType: "application/pdf", buffer: Buffer.from("x") });
  await expect(toast(page, "That file isn't a PDF")).toBeVisible();

  await page.getByRole("button", { name: "Logs" }).click();
  const dialog = page.getByRole("dialog", { name: "Logs" });
  const lines = dialog.getByTestId("log-lines");
  await expect(lines).toContainText("evt=app.start");
  await expect(lines).toContainText("code=E_NOT_PDF");
  await dialog.getByLabel("Show").selectOption("error");
  await expect(lines).not.toContainText("evt=app.start");
  await expect(lines).toContainText("code=E_NOT_PDF");

  const dl = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "Download .log" }).click();
  const d = await dl;
  expect(d.suggestedFilename()).toMatch(/^paperjam-.*\.log$/);
  const text = new TextDecoder().decode(await downloadBytes(d));
  const all = text.trim().split("\n");
  expect(all.length).toBeGreaterThan(2);
  for (const l of all) expect(l).toMatch(LOGFMT);
  expect(text).not.toContain("Confidential-Name");
  expect(text).not.toContain("bad.pdf");

  await dialog.getByRole("button", { name: "Clear" }).click();
  await expect(lines).toHaveText("No entries.");
});

test("settings persist across reloads; logging off records nothing", async ({ page }) => {
  await openApp(page, { e2e: true });
  await page.getByRole("button", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByLabel(/Keep a log/).uncheck();
  await dialog.getByLabel(/Verbose/).check();
  await dialog.getByRole("button", { name: "Done" }).click();

  await page.reload();
  await expect(page.locator("#status")).toContainText("Ready");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(dialog.getByLabel(/Keep a log/)).not.toBeChecked();
  await expect(dialog.getByLabel(/Verbose/)).toBeChecked();
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByRole("button", { name: "Logs" }).click();
  await expect(page.getByTestId("log-lines")).toHaveText("No entries.");
});

test("a CSP violation is logged as E_UNEXPECTED by directive only", async ({ page }) => {
  await openApp(page, { e2e: true });
  await page.evaluate(() => {
    const s = document.createElement("script");
    s.textContent = "window.__injected = true";
    document.body.appendChild(s);
  });
  await page.getByRole("button", { name: "Logs" }).click();
  await expect(page.getByTestId("log-lines")).toContainText(/level=error code=E_UNEXPECTED msg="csp violation script-src/);
  expect(await page.evaluate(() => (window as unknown as { __injected?: boolean }).__injected)).toBeUndefined();
});
