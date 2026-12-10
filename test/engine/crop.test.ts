import { describe, expect, test } from "vitest";
import type { CropOptions, Rect } from "../../src/contracts.ts";
import { SECRET, fixtures, mupdfText, rawDecompressed } from "../fixtures.ts";
import { GPS_CANARY, PALETTE, bigJpeg, jpegFixture, pngFixture } from "../image-fixtures.ts";
import { assertValidPdf, popplerText, tools } from "../oracles.ts";
import { engineUnderTest, failed } from "./harness.ts";

const near = (a: number[], b: number[], tol = 40) => a.every((v, i) => Math.abs(v - b[i]!) <= tol);

async function crop(bytes: Uint8Array, options: CropOptions) {
  const e = engineUnderTest();
  const doc = await e.load(bytes.slice());
  const result = await e.run({ op: "crop", inputs: [doc.id], options });
  return { e, result, id: result.outputs[0]!, out: await e.read(result.outputs[0]!) };
}

describe("crop: images", () => {
  test("the page becomes the box and shows only its pixels", async () => {
    // Blocks are 10 px: columns 1..2 (x 10..30), both rows.
    const { e, id, result } = await crop(pngFixture(), { boxes: { 0: [10, 0, 30, 20] } });
    expect(failed(result)).toEqual([]);
    const r = await e.render(id, 0, 1);
    expect([r.width, r.height]).toEqual([20, 20]);
    const at = (x: number, y: number) => [r.rgba[(y * r.width + x) * 4]!, r.rgba[(y * r.width + x) * 4 + 1]!, r.rgba[(y * r.width + x) * 4 + 2]!];
    expect(near(at(5, 5), PALETTE[1]!)).toBe(true); // col 1 row 0
    expect(near(at(15, 5), PALETTE[2]!)).toBe(true); // col 2 row 0
    expect(near(at(5, 15), PALETTE[5]!)).toBe(true); // col 1 row 1
    expect(near(at(15, 15), PALETTE[6]!)).toBe(true); // col 2 row 1
  });

  test("the pixels outside the box are gone from the file", async () => {
    // Left half red/green only appears outside the box. Check the output's
    // decoded images hold nothing but the box: their size equals the box.
    const { out } = await crop(pngFixture(), { boxes: { 0: [20, 0, 40, 10] } });
    expect(new TextDecoder("latin1").decode(out)).toMatch(/\/Width 20/);
    expect(new TextDecoder("latin1").decode(out)).not.toMatch(/\/Width 40/);
  });

  test("a rotated JPEG is cropped in the way it is shown", async () => {
    // Orientation 6: displayed 20 x 40, stored left half is on top. Display (2, 2)
    // is stored column 2, row 17: the second row, first block (magenta).
    const { e, id } = await crop(jpegFixture(6), { boxes: { 0: [0, 0, 20, 10] } });
    const r = await e.render(id, 0, 1);
    expect([r.width, r.height]).toEqual([20, 10]);
    expect(near([r.rgba[(2 * r.width + 2) * 4]!, r.rgba[(2 * r.width + 2) * 4 + 1]!, r.rgba[(2 * r.width + 2) * 4 + 2]!], PALETTE[4]!)).toBe(true);
  });

  test("no metadata comes along", async () => {
    const { out } = await crop(jpegFixture(1), { boxes: { 0: [0, 0, 20, 20] } });
    expect(new TextDecoder("latin1").decode(out)).not.toContain(GPS_CANARY);
    assertValidPdf(out);
  });

  test("hide only sets the CropBox, warns, and keeps the pixels in the file", async () => {
    const { result, id, e, out } = await crop(pngFixture(), { boxes: { 0: [0, 0, 20, 20] }, mode: "hide" });
    expect(result.report.warnings.map((w) => w.code)).toEqual(["E_CROP_HIDES_ONLY"]);
    expect(failed(result)).toEqual([]);
    const r = await e.render(id, 0, 1);
    expect([r.width, r.height]).toEqual([20, 20]);
    expect(new TextDecoder("latin1").decode(out)).toMatch(/\/Width 40/);
  });

  test("a big photo keeps its resolution when cropped", async () => {
    const { e, id } = await crop(bigJpeg(1200, 900), { boxes: { 0: [100, 100, 700, 500] } });
    const r = await e.render(id, 0, 1);
    expect([r.width, r.height]).toEqual([600, 400]);
  });

  test("validation: no box, empty box, page out of range, outside the page", async () => {
    const e = engineUnderTest();
    const doc = await e.load(pngFixture());
    const run = (boxes: Record<number, Rect>) => e.run({ op: "crop", inputs: [doc.id], options: { boxes } });
    await expect(run({})).rejects.toMatchObject({ code: "E_NO_SELECTION" });
    await expect(run({ 0: [5, 5, 5, 5] })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
    await expect(run({ 3: [0, 0, 10, 10] })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
    await expect(run({ 0: [100, 100, 200, 200] })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
    await expect(run({ 0: [0, 0, Number.NaN, 10] })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
  });
});

describe("crop: PDF pages with text", () => {
  // plain: line 1 at y=700 (page y 92), line 2 at y=680 (page y 112), x from 72.
  const box: Rect = [60, 70, 540, 100]; // line 1 only

  test("text outside the box is removed, text inside stays", async () => {
    const { result, out } = await crop(fixtures.plain!(), { boxes: { 0: box } });
    expect(failed(result)).toEqual([]);
    const text = mupdfText(out);
    expect(text).toContain("Public intro");
    expect(text).not.toContain("Second line");
    assertValidPdf(out);
    if (tools.pdftotext) expect(popplerText(out)).not.toContain("Second line");
  });

  test("a secret outside the box is not in the file", async () => {
    const { out } = await crop(fixtures.plain!(), { boxes: { 0: [60, 98, 540, 125] } });
    expect(mupdfText(out)).not.toContain(SECRET);
    expect(rawDecompressed(out)).not.toContain(SECRET);
    expect(mupdfText(out)).toContain("Second line");
  });

  test("rotated and offset-CropBox pages crop where the box was drawn", async () => {
    for (const name of ["rotated", "cropboxOffset"] as const) {
      const bytes = fixtures[name]!();
      const e = engineUnderTest();
      const doc = await e.load(bytes.slice());
      const before = await e.render(doc.id, 0, 1);
      const b: Rect = [50, 50, Math.min(before.width - 20, 260), Math.min(before.height - 20, 200)];
      const r = await e.run({ op: "crop", inputs: [doc.id], options: { boxes: { 0: b } } });
      expect(failed(r), name).toEqual([]);
      const after = await e.render(r.outputs[0]!, 0, 1);
      expect(Math.abs(after.width - (b[2] - b[0])), name).toBeLessThanOrEqual(1);
      expect(Math.abs(after.height - (b[3] - b[1])), name).toBeLessThanOrEqual(1);
      // The same pixels that were under the box are now the whole page.
      let differing = 0;
      for (let y = 4; y < after.height - 4; y += 3) {
        for (let x = 4; x < after.width - 4; x += 3) {
          const i = (y * after.width + x) * 4;
          const j = ((y + b[1]) * before.width + (x + b[0])) * 4;
          if (Math.abs(after.rgba[i]! - before.rgba[j]!) > 60) differing++;
        }
      }
      expect(differing, name).toBeLessThan(15);
    }
  });

  test("hide on a text page keeps all text in the file but shrinks the page", async () => {
    const { result, out, e, id } = await crop(fixtures.plain!(), { boxes: { 0: box }, mode: "hide" });
    expect(result.report.warnings[0]!.code).toBe("E_CROP_HIDES_ONLY");
    const r = await e.render(id, 0, 1);
    expect(Math.round(r.height)).toBe(30);
    // MuPDF clips to the CropBox when reading, but the content is still in the file.
    expect(rawDecompressed(out)).toContain("Second line");
    expect(rawDecompressed(out)).toContain(SECRET);
  });

  test("pages without a box are copied unchanged", async () => {
    const { e, id } = await crop(fixtures.multiPage!(), { boxes: { 0: box } });
    expect((await e.info(id)).pages).toBe(2);
    const r = await e.render(id, 1, 1);
    expect([r.width, r.height]).toEqual([612, 792]);
  });
});
