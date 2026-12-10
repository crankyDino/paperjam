// Image mode (SPEC-IMAGES §6): the PDF | Image toggle, crop, merge to PDF.

import { expect, test, type Page } from "@playwright/test";
import { fixtures } from "../fixtures.ts";
import { bigJpeg } from "../image-fixtures.ts";
import { popplerPageCount } from "../oracles.ts";
import { chooseOps, drawBox, fileList, loadPdf, openApp, runAndDownload, toast } from "./harness.ts";

async function showMode(page: Page, mode: "PDF" | "Image"): Promise<void> {
  // The radio inputs are visually hidden; the label is what people click.
  await page.getByRole("radiogroup", { name: "Toolkit" }).getByText(mode, { exact: true }).click();
  await expect(page.getByRole("radio", { name: mode, exact: true })).toBeChecked();
}

async function loadImages(page: Page, files: { name: string; bytes: Uint8Array }[]): Promise<void> {
  await page.locator("#fileInput").setInputFiles(files.map((f) => ({ name: f.name, mimeType: "image/jpeg", buffer: Buffer.from(f.bytes) })));
  for (const f of files) await expect(fileList(page)).toContainText(f.name);
}

const opButtons = (page: Page) => page.getByRole("group", { name: "Operations" }).getByRole("button");

test("the toggle swaps the operations and the file type", async ({ page }) => {
  const session = await openApp(page);
  await expect(opButtons(page).filter({ hasText: "Split" })).toHaveCount(1);
  await expect(page.locator("#fileInput")).toHaveAttribute("accept", /application\/pdf/);

  await showMode(page, "Image");
  for (const name of ["Crop", "Redact", "Merge to PDF", "Compress", "Scrub metadata"]) {
    await expect(opButtons(page).filter({ hasText: name })).toHaveCount(1);
  }
  for (const name of ["Split", "Encrypt", "Remove password", "Rasterise"]) await expect(opButtons(page).filter({ hasText: name })).toHaveCount(0);
  await expect(page.locator("#fileInput")).toHaveAttribute("accept", /image\/png/);
  await expect(page.getByText("No image yet.")).toBeVisible();

  await showMode(page, "PDF");
  await expect(opButtons(page).filter({ hasText: "Split" })).toHaveCount(1);
  expect(session.network).toEqual([]);
});

test("each mode keeps its own files and its own selection", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, fixtures.plain!(), "doc.pdf");
  await showMode(page, "Image");
  await expect(fileList(page)).toHaveCount(0);
  await chooseOps(page, ["Compress"]);
  await loadImages(page, [{ name: "pic.jpg", bytes: bigJpeg(400, 300) }]);
  await showMode(page, "PDF");
  await expect(fileList(page)).toContainText("doc.pdf");
  await expect(fileList(page)).not.toContainText("pic.jpg");
  await showMode(page, "Image");
  await expect(opButtons(page).filter({ hasText: "Compress" })).toHaveAttribute("aria-pressed", "true");
  await expect(fileList(page)).toContainText("pic.jpg");
});

test("a PDF dropped in Image mode is refused with a pointer to the other mode", async ({ page }) => {
  await openApp(page);
  await showMode(page, "Image");
  await page.locator("#fileInput").setInputFiles({ name: "doc.pdf", mimeType: "application/pdf", buffer: Buffer.from(fixtures.plain!()) });
  await expect(toast(page, "That file type isn't supported here")).toBeVisible();
  await expect(fileList(page)).toHaveCount(0);
});

test("crop: draw a box, download a PNG that is the size of the box", async ({ page }) => {
  const session = await openApp(page);
  await showMode(page, "Image");
  await loadImages(page, [{ name: "pic.jpg", bytes: bigJpeg(400, 300) }]);
  await chooseOps(page, ["Crop"]);
  await drawBox(page, 0, [100, 50, 300, 200]);
  await expect(page.getByTestId("crop-count")).toHaveText("1 box");
  const { bytes, name } = await runAndDownload(page);
  expect(name).toBe("pic-cropped.png");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect([dv.getUint32(16), dv.getUint32(20)]).toEqual([200, 150]);
  await expect(page.getByTestId("report-summary")).toContainText("All checks passed");
  expect(session.network).toEqual([]);
  expect(await session.cspViolations()).toEqual([]);
});

test("merge to PDF: two images become two pages, and Keep working moves to PDF mode", async ({ page }) => {
  await openApp(page);
  await showMode(page, "Image");
  await loadImages(page, [
    { name: "a.jpg", bytes: bigJpeg(400, 300) },
    { name: "b.jpg", bytes: bigJpeg(300, 400) },
  ]);
  await chooseOps(page, ["Merge to PDF"]);
  const { bytes, name } = await runAndDownload(page);
  expect(name).toBe("a-merged.pdf");
  expect(popplerPageCount(bytes)).toBe(2);
  await page.getByRole("button", { name: "Keep working on the output" }).click();
  await expect(page.getByRole("radio", { name: "PDF", exact: true })).toBeChecked();
  await expect(fileList(page)).toContainText("a-merged.pdf");
});

test("several images with no box-based step download as one zip", async ({ page }) => {
  await openApp(page);
  await showMode(page, "Image");
  await loadImages(page, [
    { name: "a.jpg", bytes: bigJpeg(400, 300) },
    { name: "b.jpg", bytes: bigJpeg(300, 400) },
  ]);
  await chooseOps(page, ["Compress"]);
  await expect(page.getByText("Runs on all 2 open images.")).toBeVisible();
  const { name } = await runAndDownload(page);
  expect(name).toBe("a-compressed.zip");
});
