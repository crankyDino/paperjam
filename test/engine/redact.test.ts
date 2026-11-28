import * as mupdf from "mupdf";
import { describe, expect, test } from "vitest";
import { SECRET, boxesFor, fixtures, mupdfText, rawDecompressed } from "../fixtures.ts";
import { assertValidPdf, pdfinfo, popplerText, tools } from "../oracles.ts";
import type { Rect, RedactOptions } from "../../src/contracts.ts";
import { boxesOn, engineUnderTest, failed, runOn } from "./harness.ts";

const redactSecret = (bytes: Uint8Array, mode: RedactOptions["mode"] = "true") =>
  runOn(engineUnderTest(), bytes, "redact", { boxes: boxesOn(0, boxesFor(bytes, 0, SECRET)), mode } satisfies RedactOptions);

function expectSecretGone(out: Uint8Array, secret = SECRET) {
  expect(mupdfText(out)).not.toContain(secret);
  expect(rawDecompressed(out)).not.toContain(secret);
  if (tools.pdftotext) expect(popplerText(out)).not.toContain(secret);
}

describe("redact (true mode)", () => {
  test("removes the boxed secret and keeps the rest of the text", async () => {
    const bytes = fixtures.plain!();
    const { result, out } = await runOn(engineUnderTest(), bytes, "redact", {
      boxes: boxesOn(0, boxesFor(bytes, 0, SECRET)),
      mode: "true",
    });
    expect(failed(result)).toEqual([]);
    expect(result.outputs).toHaveLength(1);
    expectSecretGone(out);
    expect(popplerText(out)).toContain("Public intro");
    expect(popplerText(out)).toContain("Second line stays readable");
    assertValidPdf(out);
  });

  for (const name of ["rotated", "cropboxOffset", "formXObject"] as const) {
    test(`${name}: secret removed, rest of text kept`, async () => {
      const bytes = fixtures[name]!();
      expect(boxesFor(bytes, 0, SECRET)).toHaveLength(1);
      const { result, out } = await redactSecret(bytes);
      expect(failed(result)).toEqual([]);
      expectSecretGone(out);
      expect(mupdfText(out)).toContain("Public intro");
      expect(mupdfText(out)).toContain("public outro");
      if (tools.pdftotext) expect(popplerText(out)).toContain("Second line stays readable");
    });
  }

  test("multi-page: untouched pages keep their text", async () => {
    const { result, out } = await redactSecret(fixtures.multiPage!());
    expect(failed(result)).toEqual([]);
    expectSecretGone(out);
    expect(popplerText(out, 2)).toContain("Page two has no secret");
  });

  test("hidden data: metadata, bookmarks, attachments, JS, comments, links, form values all stripped", async () => {
    const bytes = fixtures.hiddenData!();
    // Sanity: the fixture really does hide the secret in those places.
    expect(rawDecompressed(bytes).split(SECRET).length - 1).toBeGreaterThanOrEqual(8);
    const { result, out } = await redactSecret(bytes);
    expect(failed(result)).toEqual([]);
    expectSecretGone(out);
    if (tools.pdfinfo) expect(pdfinfo(out)).not.toContain(SECRET);
  });

  test("incremental save: older revisions are not carried over", async () => {
    const bytes = fixtures.incremental!();
    expect(rawDecompressed(bytes)).toContain(`${SECRET}-OLD`); // fixture sanity
    const { result, out } = await redactSecret(bytes);
    expect(failed(result)).toEqual([]);
    expectSecretGone(out);
    expect(new TextDecoder("latin1").decode(out)).not.toContain(SECRET);
  });

  test("image: pixels under the box are destroyed in the image itself, rest kept", async () => {
    // Image spans page x 100..300, y 292..392 at 1pt per pixel, so the grey
    // block (pixels x 20..90, y 30..70) sits at page x 120..190, y 322..362.
    const box: Rect = [115, 317, 195, 367];
    const engine = engineUnderTest();
    const { result, out } = await runOn(engine, fixtures.image!(), "redact", { boxes: boxesOn(0, [box]), mode: "true" });
    expect(failed(result)).toEqual([]);
    const page = await engine.render(result.outputs[0]!, 0, 1);
    let notBlack = 0;
    for (let y = 322; y < 362; y++) for (let x = 120; x < 190; x++) {
      if (page.rgba[(y * page.width + x) * 4]! > 40) notBlack++;
    }
    expect(notBlack).toBe(0);
    expect(page.rgba[(350 * page.width + 250) * 4]).toBeGreaterThan(240); // inside image, outside box
    // The image XObject's own pixels were changed, not just painted over.
    const doc = new mupdf.PDFDocument(out);
    const img = doc.loadImage(doc.findPage(0).get("Resources", "XObject").get("Im1"));
    const ipx = img.toPixmap();
    const ip = ipx.getPixels(), n = ipx.getNumberOfComponents(), stride = ipx.getStride();
    let grey = 0;
    for (let y = 0; y < ipx.getHeight(); y++) for (let x = 0; x < ipx.getWidth(); x++) {
      if (Math.abs(ip[y * stride + x * n]! - 128) < 10) grey++;
    }
    expect(grey).toBe(0);
    doc.destroy();
  });

  test("warns (E_REDACT_LEAK) when redacted text still appears elsewhere", async () => {
    const bytes = fixtures.repeated!();
    const hits = boxesFor(bytes, 0, SECRET);
    expect(hits).toHaveLength(2);
    const engine = engineUnderTest();
    const one = await runOn(engine, bytes, "redact", { boxes: boxesOn(0, [hits[0]!]), mode: "true" });
    expect(failed(one.result)).toEqual([]);
    expect(one.result.report.warnings).toHaveLength(1);
    expect(one.result.report.warnings[0]!.code).toBe("E_REDACT_LEAK");
    expect(one.result.report.warnings[0]!.detail).toContain(SECRET);
    const both = await runOn(engine, bytes, "redact", { boxes: boxesOn(0, hits), mode: "true" });
    expect(both.result.report.warnings).toEqual([]);
    expectSecretGone(both.out);
  });

  test("reports the number of boxes and pages", async () => {
    const { result } = await redactSecret(fixtures.multiPage!());
    expect(result.report.stats).toMatchObject({ boxes: 1, pages: 2 });
  });
});

describe("redact (flatten mode)", () => {
  test("no text at all, boxes black, secret gone", async () => {
    const { result, out } = await redactSecret(fixtures.hiddenData!(), "flatten");
    expect(failed(result)).toEqual([]);
    expect(result.report.checks.map((c) => c.id)).toContain("no-text");
    expect(mupdfText(out).trim()).toBe("");
    expectSecretGone(out);
    assertValidPdf(out);
  });

  test("keeps page sizes of rotated and cropped pages", async () => {
    for (const name of ["rotated", "cropboxOffset"] as const) {
      const engine = engineUnderTest();
      const src = await engine.load(fixtures[name]!());
      const { result } = await runOn(engine, fixtures[name]!(), "redact", {
        boxes: boxesOn(0, boxesFor(fixtures[name]!(), 0, SECRET)),
        mode: "flatten",
      });
      expect(failed(result)).toEqual([]);
      const a = await engine.render(src.id, 0, 1);
      const b = await engine.render(result.outputs[0]!, 0, 1);
      expect([b.width, b.height]).toEqual([a.width, a.height]);
    }
  });
});

describe("redact verification catches failures", () => {
  test("a locked (encrypted) document must be decrypted first", async () => {
    const engine = engineUnderTest();
    const doc = await engine.load(fixtures.encrypted!());
    expect(doc.needsPassword).toBe(true);
    await expect(engine.run({ op: "redact", inputs: [doc.id], options: { boxes: {}, mode: "true" } })).rejects.toMatchObject({
      code: "E_PASSWORD_REQUIRED",
    });
  });
});
