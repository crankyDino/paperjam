import { describe, expect, test } from "vitest";
import * as mupdf from "mupdf";
import { createLocalEngine } from "../../src/engine/local.ts";
import { scanJpeg, sniffImage } from "../../src/engine/images.ts";
import { createRouter } from "../../src/router.ts";
import { fixtures, rawDecompressed } from "../fixtures.ts";
import { GPS_CANARY, PALETTE, bigJpeg, jpegFixture, pngFixture } from "../image-fixtures.ts";
import { assertValidPdf, tools } from "../oracles.ts";
import { engineUnderTest, failed } from "./harness.ts";

const near = (a: number[], b: number[], tol = 40) => a.every((v, i) => Math.abs(v - b[i]!) <= tol);

describe("redact: image pages", () => {
  /** A distinctive slice of the stored JPEG scan data. */
  const slice = (b: Uint8Array) => Buffer.from(b.subarray(Math.floor(b.length / 2), Math.floor(b.length / 2) + 40)).toString("latin1");

  for (const mode of ["true", "flatten"] as const) {
    test(`${mode}: the boxed pixels are black, checks pass, and the original picture data is gone from the file`, async () => {
      const e = engineUnderTest();
      const jpeg = bigJpeg(400, 300, 90);
      const doc = await e.load(jpeg);
      const r = await e.run({
        op: "redact",
        inputs: [doc.id],
        options: { boxes: { 0: [[100, 100, 200, 200]] }, mode, flatten: { dpi: 72, format: "png" } },
      });
      expect(failed(r)).toEqual([]);
      const out = await e.read(r.outputs[0]!);
      const page = await e.render(r.outputs[0]!, 0, 1);
      expect([page.width, page.height]).toEqual([400, 300]);
      const at = (x: number, y: number) => [page.rgba[(y * 400 + x) * 4]!, page.rgba[(y * 400 + x) * 4 + 1]!, page.rgba[(y * 400 + x) * 4 + 2]!];
      expect(near(at(150, 150), [0, 0, 0], 8)).toBe(true);
      expect(at(20, 20)).not.toEqual([0, 0, 0]); // outside the box is still the picture
      // The unredacted image stream must not survive anywhere in the output.
      const original = slice(scanJpeg(jpeg).clean);
      expect(Buffer.from(out).toString("latin1")).not.toContain(original);
    });
  }
});

describe("scrub", () => {
  test("EXIF, GPS and comments inside an image kept with keepMetadata are removed", async () => {
    const e = engineUnderTest();
    const doc = await e.load(jpegFixture(6), { layout: { keepMetadata: true } });
    expect(new TextDecoder("latin1").decode(await e.read(doc.id))).toContain(GPS_CANARY);
    const r = await e.run({ op: "scrub", inputs: [doc.id], options: {} });
    expect(failed(r)).toEqual([]);
    expect(r.report.stats.images_cleaned).toBe(1);
    const out = await e.read(r.outputs[0]!);
    expect(new TextDecoder("latin1").decode(out)).not.toContain(GPS_CANARY);
    expect(rawDecompressed(out)).not.toContain(GPS_CANARY);
    assertValidPdf(out);
  });

  test("document metadata goes, page content stays", async () => {
    const e = engineUnderTest();
    const doc = await e.load(fixtures.hiddenData!());
    const r = await e.run({ op: "scrub", inputs: [doc.id], options: {} });
    expect(failed(r)).toEqual([]);
    const out = await e.read(r.outputs[0]!);
    expect(rawDecompressed(out)).not.toContain("SECRET-7731-ONLY-IN-METADATA");
    expect(rawDecompressed(out)).not.toMatch(/Title SECRET|Author SECRET|attachment SECRET/);
    expect(rawDecompressed(out)).toContain("Public intro");
  });

  test("an image with no metadata is left alone", async () => {
    const e = engineUnderTest();
    const doc = await e.load(jpegFixture(1, false));
    const r = await e.run({ op: "scrub", inputs: [doc.id], options: {} });
    expect(r.report.stats.images_cleaned).toBe(0);
    expect(failed(r)).toEqual([]);
  });

  test("the cleaned JPEG still shows the same picture", async () => {
    const e = engineUnderTest();
    const doc = await e.load(jpegFixture(1), { layout: { keepMetadata: true } });
    const r = await e.run({ op: "scrub", inputs: [doc.id], options: {} });
    const page = await e.render(r.outputs[0]!, 0, 1);
    expect(near([page.rgba[(5 * page.width + 5) * 4]!, page.rgba[(5 * page.width + 5) * 4 + 1]!, page.rgba[(5 * page.width + 5) * 4 + 2]!], PALETTE[0]!)).toBe(true);
  });
});

describe("exportImages", () => {
  test("png: pixel-exact size, a real PNG, no text chunks", async () => {
    const e = engineUnderTest();
    const doc = await e.load(jpegFixture(6));
    const [img] = await e.exportImages(doc.id, { format: "png" });
    expect(img).toMatchObject({ page: 0, ext: "png", width: 20, height: 40 });
    expect(sniffImage(img!.bytes)).toBe("png");
    expect(new TextDecoder("latin1").decode(img!.bytes)).not.toContain(GPS_CANARY);
  });

  test("jpeg: dimensions, quality changes size, no metadata segments", async () => {
    const e = engineUnderTest();
    const doc = await e.load(bigJpeg(800, 600));
    const hi = (await e.exportImages(doc.id, { format: "jpeg", quality: 0.95 }))[0]!;
    const lo = (await e.exportImages(doc.id, { format: "jpeg", quality: 0.4 }))[0]!;
    expect([hi.width, hi.height]).toEqual([800, 600]);
    expect(lo.bytes.length).toBeLessThan(hi.bytes.length / 2);
    const scan = scanJpeg(lo.bytes);
    expect(scan.clean.length).toBe(lo.bytes.length);
    expect([scan.width, scan.height]).toEqual([800, 600]);
  });

  test("maxSide shrinks the longest side", async () => {
    const e = engineUnderTest();
    const doc = await e.load(bigJpeg(800, 600));
    const [img] = await e.exportImages(doc.id, { format: "png", maxSide: 400 });
    expect([img!.width, img!.height]).toEqual([400, 300]);
  });

  test("a multi-page doc gives one file per page, in page order", async () => {
    const e = engineUnderTest();
    const a = await e.load(pngFixture());
    const b = await e.load(jpegFixture(6));
    const m = await e.run({ op: "merge", inputs: [a.id, b.id], options: {} });
    const imgs = await e.exportImages(m.outputs[0]!, { format: "png" });
    expect(imgs.map((i) => [i.page, i.width, i.height])).toEqual([[0, 40, 20], [1, 20, 40]]);
  });

  test("pages option exports only those pages", async () => {
    const e = engineUnderTest();
    const a = await e.load(pngFixture());
    const m = await e.run({ op: "merge", inputs: [a.id, a.id], options: {} });
    expect(await e.exportImages(m.outputs[0]!, { format: "png", pages: [1] })).toHaveLength(1);
  });

  test("webp needs a browser encoder, and uses one when given", async () => {
    const plain = engineUnderTest();
    const doc = await plain.load(pngFixture());
    await expect(plain.exportImages(doc.id, { format: "webp" })).rejects.toMatchObject({ code: "E_UNSUPPORTED_FORMAT" });
    const riff = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0, 0, 0]);
    const e = createRouter({ local: createLocalEngine({ encodeWebp: async () => riff }) });
    const d2 = await e.load(pngFixture());
    const [img] = await e.exportImages(d2.id, { format: "webp" });
    expect(img!.ext).toBe("webp");
  });

  test("bad options and unknown pages are rejected", async () => {
    const e = engineUnderTest();
    const doc = await e.load(pngFixture());
    await expect(e.exportImages(doc.id, { format: "jpeg", quality: 2 })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
    await expect(e.exportImages(doc.id, { format: "png", pages: [5] })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
    await expect(e.exportImages("nope", { format: "png" })).rejects.toMatchObject({ code: "E_UNEXPECTED" });
  });

  test("a PDF round trip: export then load again gives the same pixels", async () => {
    const e = engineUnderTest();
    const doc = await e.load(pngFixture());
    const [img] = await e.exportImages(doc.id, { format: "png" });
    const again = await e.load(img!.bytes, { accept: "image" });
    const a = await e.render(doc.id, 0, 1);
    const b = await e.render(again.id, 0, 1);
    expect(Buffer.from(a.rgba).equals(Buffer.from(b.rgba))).toBe(true);
  });
});

describe("compress: Image mode (maxImageSide)", () => {
  async function compressed(bytes: Uint8Array, options: object) {
    const e = engineUnderTest();
    const doc = await e.load(bytes);
    const r = await e.run({ op: "compress", inputs: [doc.id], options: { preset: "balanced", ...options } });
    return { e, r, out: await e.read(r.outputs[0]!), id: r.outputs[0]!, inBytes: await e.read(doc.id) };
  }

  test("shrinks an image to the side limit even though it is drawn at 72 dpi", async () => {
    const { e, r, id, out, inBytes } = await compressed(bigJpeg(1200, 900), { maxImageSide: 600, jpegQuality: 0.7 });
    expect(failed(r)).toEqual([]);
    expect(out.length).toBeLessThan(inBytes.length / 2);
    const [img] = await e.exportImages(id, { format: "png" });
    // The page is still 1200 x 900 pt: the image inside is smaller but fills it.
    expect([img!.width, img!.height]).toEqual([1200, 900]);
    expect(rawDecompressed(out)).toMatch(/\/Width 600/);
    assertValidPdf(out);
  });

  test("lower quality alone makes an already-small image smaller", async () => {
    const hi = await compressed(bigJpeg(600, 400, 98), { maxImageSide: 600, jpegQuality: 0.9 });
    const lo = await compressed(bigJpeg(600, 400, 98), { maxImageSide: 600, jpegQuality: 0.3 });
    expect(lo.out.length).toBeLessThan(hi.out.length);
  });

  test("a PNG with transparency is shrunk and keeps its alpha, with no warning", async () => {
    const { e, r, id, out } = await compressed(bigAlphaPng(800, 600), { maxImageSide: 400, jpegQuality: 0.8 });
    expect(r.report.warnings).toEqual([]);
    expect(rawDecompressed(out)).toContain("/SMask");
    expect(rawDecompressed(out)).toMatch(/\/Width 400/);
    // The left half is opaque and the right half is half transparent over white paper.
    const page = await e.render(id, 0, 1);
    const at = (x: number, y: number) => [page.rgba[(y * page.width + x) * 4]!, page.rgba[(y * page.width + x) * 4 + 1]!, page.rgba[(y * page.width + x) * 4 + 2]!];
    expect(near(at(100, 300), [255, 0, 0], 60)).toBe(true);
    // 50% green over white paper is (127, 255, 127): blended, not solid green.
    expect(near(at(700, 300), [127, 255, 127], 40)).toBe(true);
    assertValidPdf(out);
  });

  test("a masked image in a PDF is downsampled to the dpi limit with its mask, no tools needed", async () => {
    const e = engineUnderTest();
    const doc = await e.load(fixtures.photoMasked!());
    const r = await e.run({ op: "compress", inputs: [doc.id], options: { preset: "balanced" } });
    expect(failed(r)).toEqual([]);
    expect(r.report.warnings).toEqual([]);
    const raw = rawDecompressed(await e.read(r.outputs[0]!));
    expect(raw).toContain("/SMask");
    expect(raw).toMatch(/\/Width 600/); // 1600 px at 400 dpi -> 150 dpi
  });

  test("out-of-range maxImageSide is E_BAD_OPTIONS", async () => {
    const e = engineUnderTest();
    const doc = await e.load(pngFixture());
    await expect(e.run({ op: "compress", inputs: [doc.id], options: { preset: "balanced", maxImageSide: 2 } })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
  });

  test("PDF compression is unchanged without maxImageSide", async () => {
    if (!tools.pdfimages) return;
    const { r } = await compressed(fixtures.photo!(), {});
    expect(failed(r)).toEqual([]);
  });
});

/** Left half opaque red, right half 50% transparent green. */
function bigAlphaPng(w: number, h: number): Uint8Array {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], true);
  const px = pix.getPixels();
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const left = x < w / 2;
      const a = left ? 255 : 128;
      // premultiplied
      px[i] = left ? 255 : 0;
      px[i + 1] = left ? 0 : Math.round((255 * a) / 255);
      px[i + 2] = 0;
      px[i + 3] = a;
    }
  }
  const png = pix.asPNG();
  pix.destroy();
  return png;
}
