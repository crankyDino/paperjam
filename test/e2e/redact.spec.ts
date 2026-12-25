// Step 4: redaction at parity with the original UI, plus the toasts and
// dialogs around it (SPEC §7, §8.3).

import { expect, test } from "@playwright/test";
import { SECRET, boxesFor, fixtures } from "../fixtures.ts";
import { popplerText } from "../oracles.ts";
import { clickAt, drawBox, loadPdf, openApp, runAndDownload, toast, touchDrag } from "./harness.ts";

const pendingLabel = (page: import("@playwright/test").Page) => page.locator("#redactBtn");

test("draw → apply → run: the downloaded file has the secret removed and the rest kept", async ({ page }) => {
  await openApp(page);
  const bytes = fixtures.plain!();
  await loadPdf(page, bytes, "Payslip.pdf");
  await drawBox(page, 0, boxesFor(bytes, 0, SECRET)[0]!);
  await expect(pendingLabel(page)).toHaveText(/Apply redactions \(1\)/);
  await pendingLabel(page).click();
  await expect(toast(page, "Applied 1 redaction")).toBeVisible();
  const { bytes: out, name } = await runAndDownload(page);
  expect(name).toBe("Payslip-redacted.pdf");
  expect(popplerText(out)).not.toContain(SECRET);
  expect(popplerText(out)).toContain("Public intro");
});

test("a box can be deleted by clicking it before it's applied, not after", async ({ page }) => {
  await openApp(page);
  const bytes = fixtures.plain!();
  await loadPdf(page, bytes);
  const box = boxesFor(bytes, 0, SECRET)[0]!;
  await drawBox(page, 0, box);
  await expect(pendingLabel(page)).toHaveText(/\(1\)/);
  await clickAt(page, 0, box);
  await expect(pendingLabel(page)).toBeDisabled();
  await expect(page.getByTestId("box-count")).toHaveText("0 boxes");

  await drawBox(page, 0, box);
  await pendingLabel(page).click();
  await expect(pendingLabel(page)).toBeDisabled(); // nothing pending
  await clickAt(page, 0, box); // applied: clicking doesn't remove it
  await expect(page.getByTestId("box-count")).toHaveText("1 box");
});

test("touch: drawing works in Draw mode and not in Scroll mode", async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 800, height: 900 } });
  const page = await context.newPage();
  await openApp(page);
  const bytes = fixtures.plain!();
  await loadPdf(page, bytes);
  const box = boxesFor(bytes, 0, SECRET)[0]!;
  const toggle = page.getByRole("button", { name: /^Touch:/ });
  await toggle.click(); // → Scroll
  await expect(toggle).toHaveText("Touch: Scroll");
  await touchDrag(page, 0, box);
  await expect(page.getByTestId("box-count")).toHaveText("0 boxes");
  await toggle.click(); // → Draw
  await touchDrag(page, 0, box);
  await expect(page.getByTestId("box-count")).toHaveText("1 box");
  await context.close();
});

test("the report shows every check with an icon and text, not colour alone", async ({ page }) => {
  await openApp(page);
  const bytes = fixtures.plain!();
  await loadPdf(page, bytes);
  await drawBox(page, 0, boxesFor(bytes, 0, SECRET)[0]!);
  await runAndDownload(page);
  const checks = page.locator("[data-check]");
  await expect(checks).toHaveCount(4);
  for (const c of await checks.all()) {
    await expect(c).toContainText("✓");
    await expect(c).toContainText("Passed:");
  }
  await expect(page.locator("[data-check=text-under-boxes]")).toContainText("No text left under any box");
  await expect(page.getByTestId("report-summary")).toHaveText(/✓\s*All checks passed/);
  await expect(page.getByTestId("output-sha256")).toHaveText(/^[0-9a-f]{64}$/);
});

test("a leak warning appears when redacted text also appears elsewhere", async ({ page }) => {
  await openApp(page);
  const bytes = fixtures.repeated!();
  await loadPdf(page, bytes);
  await drawBox(page, 0, boxesFor(bytes, 0, SECRET)[0]!);
  await runAndDownload(page);
  await expect(page.locator("[data-warning=E_REDACT_LEAK]")).toContainText("Redacted text still appears elsewhere");
  const leakToast = toast(page, "Redacted text still appears elsewhere");
  await expect(leakToast).toBeVisible();

  // "Show matches" draws a highlight over the leaked text (not just a scroll + close).
  await leakToast.getByRole("button", { name: "Show matches" }).click();
  await expect(leakToast).toHaveCount(0); // the toast itself still dismisses on click
  const overlay = page.locator("canvas.overlay").first();
  await expect(overlay).toBeVisible();
  // Alpha-blended fill pixels aren't byte-exact after premultiply/unpremultiply
  // round-tripping in getImageData, so allow a little slack around the amber.
  const hasAmberPixel = () =>
    overlay.evaluate((el: HTMLCanvasElement) => {
      const ctx = el.getContext("2d")!;
      const { data } = ctx.getImageData(0, 0, el.width, el.height);
      const near = (v: number, target: number) => Math.abs(v - target) <= 12;
      for (let i = 0; i < data.length; i += 4) {
        if (near(data[i]!, 245) && near(data[i + 1]!, 158) && near(data[i + 2]!, 11)) return true;
      }
      return false;
    });
  expect(await hasAmberPixel()).toBe(true);

  // Drawing a real box over the leaked (second) occurrence clears its highlight.
  await drawBox(page, 0, boxesFor(bytes, 0, SECRET)[1]!);
  await expect.poll(hasAmberPixel).toBe(false);
});

test("the Verification panel's leak warning is clickable and scrolls to the match, same as the toast", async ({ page }) => {
  await openApp(page);
  // A leak on page 2, so clicking has something real to scroll to (page 1
  // starts in view; page 2 does not).
  const bytes = fixtures.leakOnPageTwo!();
  await loadPdf(page, bytes);
  await drawBox(page, 0, boxesFor(bytes, 0, SECRET)[0]!);
  await runAndDownload(page);

  // Dismiss the toast first: the report row must work on its own, not only
  // while the toast that originally announced it is still showing.
  const leakToast = toast(page, "Redacted text still appears elsewhere");
  await leakToast.getByLabel("Dismiss").click();
  await expect(leakToast).toHaveCount(0);

  await expect(page.locator('[data-page-num="2"]')).not.toBeInViewport();
  const warningRow = page.locator("[data-warning=E_REDACT_LEAK]").getByRole("button");
  await warningRow.click();
  await expect(page.locator('[data-page-num="2"]')).toBeInViewport();

  // Page 2 renders lazily once scrolled into view, so its overlay may not be
  // painted yet: poll rather than sample once.
  const overlay = page.locator("canvas.overlay").nth(1);
  const hasAmberPixel = () =>
    overlay.evaluate((el: HTMLCanvasElement) => {
      const ctx = el.getContext("2d")!;
      const { data } = ctx.getImageData(0, 0, el.width, el.height);
      const near = (v: number, target: number) => Math.abs(v - target) <= 12;
      for (let i = 0; i < data.length; i += 4) {
        if (near(data[i]!, 245) && near(data[i + 1]!, 158) && near(data[i + 2]!, 11)) return true;
      }
      return false;
    });
  await expect.poll(hasAmberPixel).toBe(true);
});

test("a file that isn't a PDF gets the E_NOT_PDF toast", async ({ page }) => {
  await openApp(page);
  await page.locator("#fileInput").setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("just text") });
  const t = toast(page, "That file isn't a PDF");
  await expect(t).toBeVisible();
  await expect(t).toContainText("Check the file type, or export it to PDF first");
});

test("encrypted file: password prompt, wrong password toast, then it opens", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, fixtures.encrypted!(), "locked.pdf", { locked: true });
  const dialog = page.getByRole("dialog", { name: "This PDF is password-protected" });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel(/Enter its password/).fill("nope");
  await dialog.getByRole("button", { name: "Unlock" }).click();
  await expect(toast(page, "Wrong password")).toBeVisible();
  const retry = page.getByRole("dialog", { name: "Wrong password" });
  await expect(retry.locator("input")).toHaveValue("");
  await retry.locator("input").fill("pw");
  await retry.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("list", { name: "Open files" })).toContainText("locked.pdf · 1 page");
});

test("restricted file: the user password isn't enough, so the owner password is asked for", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, fixtures.restricted!(), "restricted.pdf", { locked: true });
  const first = page.getByRole("dialog", { name: "This PDF is password-protected" });
  await first.locator("input").fill("u");
  await first.getByRole("button", { name: "Unlock" }).click();
  await expect(toast(page, "The file's owner blocked editing")).toBeVisible();
  const owner = page.getByRole("dialog", { name: "The file's owner blocked editing" });
  await owner.locator("input").fill("o");
  await owner.getByRole("button", { name: "Unlock" }).click();
  await expect(page.getByRole("list", { name: "Open files" })).toContainText("restricted.pdf · 1 page");
});

test("a PDF with layers shows the layers warning", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, fixtures.hiddenLayer!(), "layers.pdf");
  await expect(toast(page, "This PDF has layers")).toContainText("Flatten to images");
  await expect(page.getByTitle(/Has layers/)).toBeVisible();
});

test("toasts: each kind times out on its own schedule; live regions match severity", async ({ page }) => {
  await page.clock.install();
  await openApp(page);
  await page.locator("#fileInput").setInputFiles({ name: "x.pdf", mimeType: "application/pdf", buffer: Buffer.from("nope") });
  await loadPdf(page, fixtures.hiddenLayer!(), "layers.pdf");
  const error = toast(page, "That file isn't a PDF");
  const info = toast(page, "This PDF has layers");
  await expect(error).toBeVisible();
  await expect(info).toBeVisible();
  await expect(page.getByRole("alert").filter({ has: error })).toHaveAttribute("aria-live", "assertive");
  await expect(page.getByRole("status").filter({ has: info })).toHaveAttribute("aria-live", "polite");
  // Info (8 s) is gone well before the error (80 s).
  await page.clock.runFor(9_000);
  await expect(info).toHaveCount(0);
  await expect(error).toBeVisible();
  await page.clock.runFor(72_000);
  await expect(error).toHaveCount(0);
});

test("WebAssembly unavailable → blocking E_WASM_INIT dialog, not a toast", async ({ page }) => {
  await page.addInitScript(() => {
    delete (globalThis as { WebAssembly?: unknown }).WebAssembly;
  });
  await openApp(page, { waitForEngine: false });
  const dialog = page.getByRole("dialog", { name: "The PDF engine couldn't start" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("WebAssembly must be enabled");
  await expect(dialog.getByRole("button", { name: "Reload" })).toBeVisible();
  await expect(page.locator("[data-toast]")).toHaveCount(0);
});
