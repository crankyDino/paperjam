import { describe, expect, test } from "vitest";
import type { CompressOptions } from "../../src/contracts.ts";
import { fixtures, numbered } from "../fixtures.ts";
import { assertValidPdf, pdfImages, popplerPageCount, popplerText, tools } from "../oracles.ts";
import { engineUnderTest, failed } from "./harness.ts";

async function compress(bytes: Uint8Array, options: CompressOptions) {
  const e = engineUnderTest();
  const doc = await e.load(bytes.slice());
  const result = await e.run({ op: "compress", inputs: [doc.id], options });
  return { result, out: await e.read(result.outputs[0]!) };
}

describe("compress: lossless", () => {
  test("an uncompressed file gets smaller with the same pages and text", async () => {
    const bytes = numbered(20);
    const { result, out } = await compress(bytes, { preset: "lossless" });
    expect(failed(result)).toEqual([]);
    expect(out.length).toBeLessThan(bytes.length);
    expect(popplerPageCount(out)).toBe(20);
    for (const p of [1, 10, 20]) expect(popplerText(out, p)).toBe(popplerText(bytes, p));
    assertValidPdf(out);
  });

  test("reports sizes before and after", async () => {
    const bytes = numbered(5);
    const { result, out } = await compress(bytes, { preset: "lossless" });
    expect(result.report.stats).toMatchObject({ in_kb: Math.round(bytes.length / 1024), out_kb: Math.round(out.length / 1024) });
  });

  test("images keep their full resolution", async () => {
    const { out } = await compress(fixtures.photo!(), { preset: "lossless" });
    if (tools.pdfimages) expect(pdfImages(out)[0]).toMatchObject({ width: 1600, height: 1200 });
  });
});

describe.skipIf(!tools.pdfimages)("compress: downsampling", () => {
  test("balanced: every image ends up at or below 150 dpi, text intact, file much smaller", async () => {
    const bytes = fixtures.photo!();
    expect(pdfImages(bytes)[0]!.xppi).toBe(400); // fixture sanity
    const { result, out } = await compress(bytes, { preset: "balanced" });
    expect(failed(result)).toEqual([]);
    for (const img of pdfImages(out)) {
      expect(img.xppi).toBeLessThanOrEqual(150);
      expect(img.yppi).toBeLessThanOrEqual(150);
      expect(img.xppi).toBeGreaterThanOrEqual(140); // downsampled to the limit, not past it
    }
    expect(out.length).toBeLessThan(bytes.length / 10);
    expect(popplerText(out)).toContain("Photo page caption");
    assertValidPdf(out);
  });

  test("the downsampled image is not flipped or shifted", async () => {
    // The fixture's green channel rises from 0 (top row) to 255 (bottom row).
    const e = engineUnderTest();
    const src = await e.load(fixtures.photo!());
    const r = await e.run({ op: "compress", inputs: [src.id], options: { preset: "small" } });
    // Image drawn at page x 72..360, y 176..392 (page space). Sample bands
    // 10% in from its top and bottom edges, at 1 px per point.
    const band = async (id: string, y: number) => {
      const p = await e.render(id, 0, 1);
      let g = 0;
      for (let x = 100; x < 330; x++) g += p.rgba[(y * p.width + x) * 4 + 1]!;
      return g / 230;
    };
    for (const y of [198, 370]) expect(Math.abs((await band(r.outputs[0]!, y)) - (await band(src.id, y)))).toBeLessThan(8);
    expect(await band(r.outputs[0]!, 198)).toBeLessThan(60);
    expect(await band(r.outputs[0]!, 370)).toBeGreaterThan(190);
  });

  test("small: lower limit than balanced", async () => {
    const { out } = await compress(fixtures.photo!(), { preset: "small" });
    expect(pdfImages(out)[0]!.xppi).toBeLessThanOrEqual(96);
  });

  test("maxImageDpi overrides the preset", async () => {
    const { out } = await compress(fixtures.photo!(), { preset: "balanced", maxImageDpi: 200 });
    const img = pdfImages(out)[0]!;
    expect(img.xppi).toBeLessThanOrEqual(200);
    expect(img.xppi).toBeGreaterThan(150);
  });

  test("images already under the limit are left alone", async () => {
    const { out } = await compress(fixtures.photo!(), { preset: "balanced", maxImageDpi: 600 });
    expect(pdfImages(out)[0]).toMatchObject({ width: 1600, height: 1200 });
  });

  test("images with a soft mask are downsampled together with their mask, with no warning", async () => {
    const { result, out } = await compress(fixtures.photoMasked!(), { preset: "balanced" });
    expect(failed(result)).toEqual([]);
    expect(result.report.warnings).toEqual([]);
    const imgs = pdfImages(out);
    const colour = imgs.find((i) => i.type === "image");
    expect(colour!.xppi).toBeLessThanOrEqual(150);
    expect(colour!.xppi).toBeGreaterThanOrEqual(140);
    expect(imgs.some((i) => i.type === "smask")).toBe(true);
  });

  test("bad options → E_BAD_OPTIONS", async () => {
    await expect(compress(fixtures.photo!(), { preset: "balanced", maxImageDpi: 0 })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
    await expect(compress(fixtures.photo!(), { preset: "balanced", jpegQuality: 2 })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
  });
});
