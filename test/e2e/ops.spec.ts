// Steps 5–8 (UI side): page grid + merge/split, encrypt, compress, pipeline.

import { expect, test } from "@playwright/test";
import { fixtures, numbered } from "../fixtures.ts";
import { pdfinfo, popplerPageCount, popplerText, unzipEntry, unzipList } from "../oracles.ts";
import { chooseOps, fileList, loadPdf, loadPdfs, openApp, runAndDownload } from "./harness.ts";

const firstLines = (pdf: Uint8Array) =>
  Array.from({ length: popplerPageCount(pdf) }, (_, i) => popplerText(pdf, i + 1).trim().split("\n")[0]);

test("merge two files in an order set with the keyboard", async ({ page }) => {
  await openApp(page);
  await loadPdfs(page, [
    { name: "a.pdf", bytes: numbered(2) },
    { name: "b.pdf", bytes: numbered(1) },
  ]);
  const tiles = page.getByRole("button", { name: /^[ab]\.pdf page \d+, position/ });
  await expect(tiles).toHaveCount(3);
  // Move b.pdf's page to the front: focus it, Alt+Left twice.
  const last = page.getByRole("button", { name: /^b\.pdf page 1, position 3/ });
  await last.focus();
  await page.keyboard.press("Alt+ArrowLeft");
  await page.keyboard.press("Alt+ArrowLeft");
  await expect(page.getByRole("button", { name: /^b\.pdf page 1, position 1/ })).toBeFocused();
  // Delete a.pdf page 2.
  await page.getByRole("button", { name: /^a\.pdf page 2, position 3/ }).focus();
  await page.keyboard.press("Delete");
  await expect(tiles).toHaveCount(2);

  await chooseOps(page, ["Merge"]);
  const { bytes, name } = await runAndDownload(page);
  expect(name).toBe("a-merged.pdf");
  expect(firstLines(bytes)).toEqual(["Page 1 of 1", "Page 1 of 2"]);
});

test("the pages sidebar sits beside the document; clicking a page jumps to it", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, numbered(5), "five.pdf");
  const sidebar = page.getByRole("complementary", { name: "Pages" });
  await expect(sidebar).toBeVisible();
  await expect(page.locator("canvas.overlay").first()).toBeVisible();
  const doc = await page.locator("#canvasPanel").boundingBox();
  const side = await sidebar.boundingBox();
  expect(side!.x).toBeGreaterThanOrEqual(doc!.x + doc!.width - 1); // to the right
  await expect(page.getByRole("tab")).toHaveCount(0);

  await sidebar.getByRole("button", { name: /^five\.pdf page 5, position 5/ }).click();
  await expect(page.locator('[data-page-num="5"]')).toBeInViewport();
});

test("split into three files downloads one zip", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, numbered(5), "five.pdf");
  await chooseOps(page, ["Split"]);
  await page.getByLabel("Page ranges").fill("1-2,3,4-");
  const { bytes, name } = await runAndDownload(page);
  expect(name).toBe("five-split.zip");
  const zip = unzipList(bytes);
  expect(zip.ok).toBe(true);
  expect(zip.names).toEqual(["five-split-part-1.pdf", "five-split-part-2.pdf", "five-split-part-3.pdf"]);
  expect(popplerPageCount(unzipEntry(bytes, zip.names[0]!))).toBe(2);
  expect(firstLines(unzipEntry(bytes, zip.names[2]!))).toEqual(["Page 4 of 5", "Page 5 of 5"]);
});

test("encrypt: the download is AES-256 and the password fields are emptied", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, fixtures.plain!(), "plain.pdf");
  await chooseOps(page, ["Encrypt"]);
  await page.getByLabel(/Password to open/).fill("open-me");
  await page.getByLabel(/Owner password/).fill("owner-1");
  const { bytes } = await runAndDownload(page);
  expect(pdfinfo(bytes, "open-me")).toMatch(/Encrypted:\s+yes .*algorithm:AES-256/);
  expect(pdfinfo(bytes)).toMatch(/Incorrect password/);
  await expect(page.getByLabel(/Password to open/)).toHaveValue("");
  await expect(page.getByLabel(/Owner password/)).toHaveValue("");
});

test("compress: the report shows sizes before and after", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, fixtures.photo!(), "photo.pdf");
  await chooseOps(page, ["Compress"]);
  await page.getByRole("radiogroup", { name: "Compression preset" }).getByText("Small").click();
  const { bytes } = await runAndDownload(page);
  expect(bytes.length).toBeLessThan(fixtures.photo!().length / 10);
  await expect(page.locator("#report")).toContainText(/in kb: \d+ · out kb: \d+/);
});

test("pipeline: shows the enforced order; an invalid chain is explained and can't run", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, fixtures.plain!());
  await chooseOps(page, ["Encrypt", "Compress", "Redact"]);
  await expect(page.getByTestId("run-order")).toHaveText("Runs as: Redact → Compress → Encrypt");
  await chooseOps(page, ["Merge", "Split"]);
  await expect(page.getByRole("alert").filter({ hasText: "Merge and split can't run together" })).toBeVisible();
  await expect(page.locator("#exportBtn")).toBeDisabled();
});

test("rasterise is terminal: a chain with Encrypt after it is explained and can't run", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, fixtures.plain!());
  await chooseOps(page, ["Redact", "Rasterise", "Encrypt"]);
  await expect(page.getByRole("alert").filter({ hasText: "Rasterise saves the pages as image files" })).toBeVisible();
  await expect(page.locator("#exportBtn")).toBeDisabled();
  await chooseOps(page, ["Redact", "Rasterise"]);
  await expect(page.getByTestId("run-order")).toHaveText("Runs as: Redact → Rasterise");
  await expect(page.locator("#exportBtn")).toBeEnabled();
});

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isPng = (b: Uint8Array) => PNG_SIG.every((v, i) => b[i] === v);
const pngSize = (b: Uint8Array) => {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return [v.getUint32(16), v.getUint32(20)];
};

test("rasterise (PNG): a one-page PDF downloads one PNG at the chosen dpi, not a PDF", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, fixtures.plain!(), "doc.pdf");
  await chooseOps(page, ["Rasterise"]);
  await page.getByRole("radiogroup", { name: "Image format" }).getByText("PNG").click();
  const { bytes, name } = await runAndDownload(page);
  expect(name).toBe("doc-flattened.png");
  expect(isPng(bytes)).toBe(true);
  expect(new TextDecoder().decode(bytes.subarray(0, 4))).not.toBe("%PDF");
  // US Letter (612 × 792 pt) at the default 150 dpi.
  expect(pngSize(bytes)).toEqual([Math.round((612 * 150) / 72), Math.round((792 * 150) / 72)]);
  await expect(page.getByTestId("report-summary")).toContainText("All checks passed");
});

test("rasterise (JPEG, default): a multi-page PDF downloads one zip of JPEGs, one per page", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, numbered(3), "three.pdf");
  await chooseOps(page, ["Rasterise"]);
  const { bytes, name } = await runAndDownload(page);
  expect(name).toBe("three-flattened.zip");
  const zip = unzipList(bytes);
  expect(zip.ok).toBe(true);
  expect(zip.names).toEqual(["three-flattened-p1.jpg", "three-flattened-p2.jpg", "three-flattened-p3.jpg"]);
  for (const n of zip.names) expect([...unzipEntry(bytes, n).subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
});

test("redact → rasterise from the UI downloads the redacted page as an image", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, fixtures.plain!(), "doc.pdf");
  await chooseOps(page, ["Redact", "Rasterise"]);
  await page.getByRole("radiogroup", { name: "Image format" }).getByText("PNG").click();
  const { bytes, name } = await runAndDownload(page);
  expect(name).toBe("doc-redacted-flattened.png");
  expect(isPng(bytes)).toBe(true);
  await expect(page.getByTestId("report-summary")).toContainText("All checks passed");
});

test("rasterise on its own leaves the open file usable; Keep working opens the images in Image mode", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, numbered(2), "two.pdf");
  await chooseOps(page, ["Rasterise"]);
  expect((await runAndDownload(page)).name).toBe("two-flattened.zip");
  // A second run on the same file: it must not have been released.
  await chooseOps(page, ["Compress"]);
  const again = await runAndDownload(page);
  expect(again.name).toBe("two-compressed.pdf");
  expect(popplerPageCount(again.bytes)).toBe(2);
  await chooseOps(page, ["Rasterise"]);
  await runAndDownload(page);
  await page.getByRole("button", { name: "Keep working on the output" }).click();
  await expect(page.getByRole("radio", { name: "Image", exact: true })).toBeChecked();
  await expect(fileList(page)).toContainText("two-flattened-p1.jpg");
  await expect(fileList(page)).toContainText("two-flattened-p2.jpg");
});

test("split → rasterise: every part is named after the input with its part number", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, numbered(3), "three.pdf");
  await chooseOps(page, ["Split", "Rasterise"]);
  await page.getByRole("radiogroup", { name: "Split by" }).getByText("Per page").click();
  await page.getByRole("radiogroup", { name: "Image format" }).getByText("PNG").click();
  const { bytes, name } = await runAndDownload(page);
  expect(name).toBe("three-split-flattened.zip");
  const zip = unzipList(bytes);
  expect(zip.names).toEqual(["three-split-flattened-part-1.png", "three-split-flattened-part-2.png", "three-split-flattened-part-3.png"]);
  for (const n of zip.names) expect(isPng(unzipEntry(bytes, n))).toBe(true);
});

test("redact → encrypt chain from the UI", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, fixtures.plain!(), "chain.pdf");
  await chooseOps(page, ["Redact", "Encrypt"]);
  await page.getByLabel(/Owner password/).fill("o");
  const { bytes, name } = await runAndDownload(page);
  expect(name).toBe("chain-redacted-encrypted.pdf");
  expect(pdfinfo(bytes)).toMatch(/algorithm:AES-256/);
});

test("rename a file and the new name is used when saving", async ({ page }) => {
  await openApp(page);
  await loadPdf(page, numbered(1), "original.pdf");
  await page.getByRole("button", { name: "Rename original.pdf" }).click();
  const field = page.getByLabel("New name for original.pdf");
  await field.fill("renamed-report");
  await field.press("Enter");
  await expect(fileList(page)).toContainText("renamed-report");
  await expect(fileList(page)).not.toContainText("original.pdf");
  await chooseOps(page, ["Redact"]);
  const { name } = await runAndDownload(page);
  expect(name).toBe("renamed-report-redacted.pdf");
});
