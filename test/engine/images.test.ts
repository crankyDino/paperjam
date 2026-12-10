import { describe, expect, test } from "vitest";
import * as mupdf from "mupdf";
import type { Engine, RenderedPage } from "../../src/contracts.ts";
import { createLocalEngine } from "../../src/engine/local.ts";
import { scanJpeg, sniffImage } from "../../src/engine/images.ts";
import { createRouter } from "../../src/router.ts";
import { fixtures } from "../fixtures.ts";
import { BLOCK, GPS_CANARY, PALETTE, blockColor, displaySize, jpegFixture, pngFixture, storedFor } from "../image-fixtures.ts";
import { rawDecompressed } from "../fixtures.ts";
import { assertValidPdf } from "../oracles.ts";
import { engineUnderTest, failed } from "./harness.ts";

const px = (r: RenderedPage, x: number, y: number): number[] => {
  const i = (y * r.width + x) * 4;
  return [r.rgba[i]!, r.rgba[i + 1]!, r.rgba[i + 2]!];
};
const near = (a: number[], b: number[], tol = 40) => a.every((v, i) => Math.abs(v - b[i]!) <= tol);

describe("sniffImage", () => {
  test("recognises formats by their first bytes, not a file name", () => {
    expect(sniffImage(jpegFixture(1, false))).toBe("jpeg");
    expect(sniffImage(pngFixture())).toBe("png");
    expect(sniffImage(new TextEncoder().encode("GIF89a......"))).toBe("gif");
    expect(sniffImage(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))).toBe("webp");
    expect(sniffImage(new TextEncoder().encode("hello world, not an image"))).toBeNull();
  });
});

describe("scanJpeg", () => {
  test("reads orientation and size, and drops EXIF and comments", () => {
    const scan = scanJpeg(jpegFixture(6));
    expect(scan.orientation).toBe(6);
    expect([scan.width, scan.height]).toEqual([40, 20]);
    expect(new TextDecoder("latin1").decode(scan.clean)).not.toContain(GPS_CANARY);
    expect(scan.clean.length).toBeLessThan(jpegFixture(6).length);
  });
  test("rejects a truncated file", () => {
    expect(() => scanJpeg(jpegFixture(1).subarray(0, 12))).toThrowError(/truncated|segment|frame/);
  });
});

describe("loader: images become one-page PDFs", () => {
  test.each([1, 2, 3, 4, 5, 6, 7, 8])("EXIF orientation %i is shown the right way up", async (o) => {
    const e = engineUnderTest();
    const doc = await e.load(jpegFixture(o), { accept: "image" });
    expect(doc).toMatchObject({ pages: 1, source: "image" });
    const [dw, dh] = displaySize(o);
    const r = await e.render(doc.id, 0, 1);
    expect([r.width, r.height]).toEqual([dw, dh]);
    for (let by = 0; by < dh / BLOCK; by++) {
      for (let bx = 0; bx < dw / BLOCK; bx++) {
        const X = bx * BLOCK + BLOCK / 2;
        const Y = by * BLOCK + BLOCK / 2;
        const [c, row] = storedFor(o, X, Y);
        const want = blockColor(Math.floor(c / BLOCK), Math.floor(row / BLOCK));
        expect(near(px(r, X, Y), want), `orientation ${o} block ${bx},${by}`).toBe(true);
      }
    }
  });

  test("EXIF, GPS and comments are not in the PDF", async () => {
    const e = engineUnderTest();
    const doc = await e.load(jpegFixture(6));
    const bytes = await e.read(doc.id);
    expect(rawDecompressed(bytes)).not.toContain(GPS_CANARY);
    expect(new TextDecoder("latin1").decode(bytes)).not.toContain(GPS_CANARY);
    assertValidPdf(bytes);
  });

  test("keepMetadata leaves the JPEG as it was", async () => {
    const e = engineUnderTest();
    const doc = await e.load(jpegFixture(1), { layout: { keepMetadata: true } });
    expect(new TextDecoder("latin1").decode(await e.read(doc.id))).toContain(GPS_CANARY);
  });

  test("a PNG with transparency keeps its alpha", async () => {
    const e = engineUnderTest();
    const doc = await e.load(pngFixture(true));
    const bytes = await e.read(doc.id);
    expect(rawDecompressed(bytes)).toContain("/SMask");
    assertValidPdf(bytes);
  });

  test("the page is the image's size in points", async () => {
    const e = engineUnderTest();
    const doc = await e.load(pngFixture());
    const r = await e.render(doc.id, 0, 1);
    expect([r.width, r.height]).toEqual([40, 20]);
  });

  test("WebP goes through the decoder it is given", async () => {
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3]);
    const rgba = new Uint8ClampedArray(16 * 8 * 4).fill(255);
    const e = createRouter({ local: createLocalEngine({ decode: async () => ({ width: 16, height: 8, rgba }) }) });
    const doc = await e.load(webp);
    expect(doc).toMatchObject({ pages: 1, source: "image" });
    const r = await e.render(doc.id, 0, 1);
    expect([r.width, r.height]).toEqual([16, 8]);
  });

  test("WebP without a decoder is E_UNSUPPORTED_FORMAT", async () => {
    const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1, 2, 3]);
    await expect(createRouter({ local: createLocalEngine({ decode: undefined }) }).load(webp)).rejects.toMatchObject({ code: "E_UNSUPPORTED_FORMAT" });
  });

  test("a damaged JPEG is E_IMAGE_DECODE", async () => {
    await expect(engineUnderTest().load(jpegFixture(1).subarray(0, 40))).rejects.toMatchObject({ code: "E_IMAGE_DECODE" });
  });

  test("an image over the pixel limit is E_IMAGE_TOO_LARGE before decoding", async () => {
    // A JPEG header claiming 20000 x 20000 pixels (400 MP).
    const fake = scanFrameJpeg(20000, 20000);
    await expect(engineUnderTest().load(fake)).rejects.toMatchObject({ code: "E_IMAGE_TOO_LARGE" });
  });

  test("accept: wrong kind of file is E_UNSUPPORTED_FORMAT", async () => {
    const e = engineUnderTest();
    await expect(e.load(fixtures.plain!(), { accept: "image" })).rejects.toMatchObject({ code: "E_UNSUPPORTED_FORMAT" });
    await expect(e.load(pngFixture(), { accept: "pdf" })).rejects.toMatchObject({ code: "E_UNSUPPORTED_FORMAT" });
    await expect(e.load(new TextEncoder().encode("plain text"), { accept: "image" })).rejects.toMatchObject({ code: "E_UNSUPPORTED_FORMAT" });
  });

  test("PDF loading is unchanged: source is pdf", async () => {
    expect((await engineUnderTest().load(fixtures.plain!())).source).toBe("pdf");
  });
});

/** Minimal JPEG: SOI, SOF0 with the given size, SOS, EOI. Enough for the size check. */
function scanFrameJpeg(w: number, h: number): Uint8Array {
  return new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, h >> 8, h & 255, w >> 8, w & 255, 1, 1, 0x11, 0,
    0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0xff, 0xd9,
  ]);
}

describe("merge to PDF: layout", () => {
  async function loadTwo(e: Engine, a: Uint8Array, b: Uint8Array) {
    return [await e.load(a, { accept: "image" }), await e.load(b, { accept: "image" })];
  }

  test("fit keeps each image's own page size", async () => {
    const e = engineUnderTest();
    const docs = await loadTwo(e, jpegFixture(1), jpegFixture(6));
    const r = await e.run({ op: "merge", inputs: docs.map((d) => d.id), options: { layout: { pageSize: "fit" } } });
    expect(failed(r)).toEqual([]);
    const sizes = await Promise.all([0, 1].map((p) => e.render(r.outputs[0]!, p, 1).then((x) => [x.width, x.height])));
    expect(sizes).toEqual([[40, 20], [20, 40]]);
  });

  test("a4 puts the image inside the margins, centred, from the original", async () => {
    const e = engineUnderTest();
    const docs = await loadTwo(e, jpegFixture(1), jpegFixture(1));
    const r = await e.run({ op: "merge", inputs: docs.map((d) => d.id), options: { layout: { pageSize: "a4", margin: 36, fit: "contain" } } });
    expect(failed(r)).toEqual([]);
    const page = await e.render(r.outputs[0]!, 0, 1);
    // Landscape image -> landscape A4 (842 x 595).
    expect([page.width, page.height]).toEqual([842, 595]);
    // Contain: width-limited, scale (842-72)/40 = 19.25, height 385 centred vertically.
    expect(near(px(page, 5, 5), [255, 255, 255])).toBe(true); // margin is white paper
    const top = Math.round((595 - 385) / 2);
    expect(near(px(page, 100, top + 10), PALETTE[0]!)).toBe(true); // red block, first column
    expect(near(px(page, 100, top - 5), [255, 255, 255])).toBe(true);
    expect((await e.info(r.outputs[0]!)).pages).toBe(2);
  });

  test("cover fills the area inside the margins and nothing leaks into them", async () => {
    const e = engineUnderTest();
    const [a] = await loadTwo(e, jpegFixture(1), jpegFixture(1));
    const r = await e.run({ op: "merge", inputs: [a!.id], options: { layout: { pageSize: "letter", margin: 50, fit: "cover" } } });
    const page = await e.render(r.outputs[0]!, 0, 1);
    expect([page.width, page.height]).toEqual([792, 612]);
    // Cover scales 25.6x and clips to the 50 pt margin: the image overflows
    // to the left of x = 50, but must not be drawn there.
    expect(near(px(page, 45, 300), [255, 255, 255])).toBe(true);
    expect(near(px(page, 60, 300), PALETTE[0]!)).toBe(true);
  });

  test("a margin that leaves no room is E_BAD_OPTIONS", async () => {
    const e = engineUnderTest();
    const [a] = await loadTwo(e, jpegFixture(1), jpegFixture(1));
    await expect(e.run({ op: "merge", inputs: [a!.id], options: { layout: { pageSize: "a4", margin: 400 } } })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
  });

  test("layout works on docs with no original (a cropped image) by rendering the page", async () => {
    const e = engineUnderTest();
    const [a] = await loadTwo(e, pngFixture(), pngFixture());
    const c = await e.run({ op: "crop", inputs: [a!.id], options: { boxes: { 0: [0, 0, 20, 20] } } });
    const r = await e.run({ op: "merge", inputs: c.outputs, options: { layout: { pageSize: "a4" } } });
    expect((await e.info(r.outputs[0]!)).pages).toBe(1);
    expect(failed(r)).toEqual([]);
  });
});

describe("originals are not carried into outputs", () => {
  test("a crop output holds only the cropped pixels", async () => {
    const e = engineUnderTest();
    const doc = await e.load(jpegFixture(1));
    const r = await e.run({ op: "crop", inputs: [doc.id], options: { boxes: { 0: [0, 0, 20, 20] } } });
    const bytes = await e.read(r.outputs[0]!);
    expect(new TextDecoder("latin1").decode(bytes)).not.toContain(GPS_CANARY);
    const page = await e.render(r.outputs[0]!, 0, 1);
    expect([page.width, page.height]).toEqual([20, 20]);
  });
});
