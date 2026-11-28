import { describe, expect, test } from "vitest";
import { fixtures } from "../fixtures.ts";
import { popplerPageCount } from "../oracles.ts";
import { engineUnderTest } from "./harness.ts";

const enc = (s: string) => new TextEncoder().encode(s);

describe("load", () => {
  test("reports page count and size", async () => {
    const bytes = fixtures.multiPage!();
    const doc = await engineUnderTest().load(bytes);
    expect(doc).toMatchObject({ pages: popplerPageCount(bytes), needsPassword: false, sizeBytes: bytes.length });
  });

  test("non-PDF bytes → E_NOT_PDF", async () => {
    await expect(engineUnderTest().load(enc("hello, this is a text file"))).rejects.toMatchObject({ code: "E_NOT_PDF" });
  });

  test("a PDF header with nothing usable behind it → E_PDF_CORRUPT", async () => {
    await expect(engineUnderTest().load(enc("%PDF-1.7\n" + "garbage ".repeat(50)))).rejects.toMatchObject({
      code: "E_PDF_CORRUPT",
    });
  });

  test("an encrypted file loads locked", async () => {
    const doc = await engineUnderTest().load(fixtures.encrypted!());
    expect(doc).toMatchObject({ needsPassword: true, pages: 0 });
  });

  test("hidden layers are detected", async () => {
    const e = engineUnderTest();
    expect((await e.load(fixtures.hiddenLayer!())).hasLayers).toBe(true);
    expect((await e.load(fixtures.plain!())).hasLayers).toBe(false);
  });
});

describe("documents", () => {
  test("render: 1 point = 1 pixel at scale 1, rotation and crop box applied", async () => {
    const e = engineUnderTest();
    const plain = await e.render((await e.load(fixtures.plain!())).id, 0, 1);
    expect([plain.width, plain.height]).toEqual([612, 792]);
    const rotated = await e.render((await e.load(fixtures.rotated!())).id, 0, 1);
    expect([rotated.width, rotated.height]).toEqual([792, 612]);
    const cropped = await e.render((await e.load(fixtures.cropboxOffset!())).id, 0, 2);
    expect([cropped.width, cropped.height]).toEqual([800, 1200]);
  });

  test("read returns the loaded bytes; release makes the ID unusable", async () => {
    const e = engineUnderTest();
    const bytes = fixtures.plain!();
    const doc = await e.load(bytes.slice());
    expect(await e.read(doc.id)).toEqual(bytes);
    await e.release(doc.id);
    await expect(e.read(doc.id)).rejects.toMatchObject({ code: "E_UNEXPECTED" });
  });

  test("ops never modify their input; outputs get new IDs", async () => {
    const e = engineUnderTest();
    const bytes = fixtures.plain!();
    const doc = await e.load(bytes.slice());
    const r = await e.run({ op: "redact", inputs: [doc.id], options: { boxes: { 0: [[0, 0, 612, 792]] }, mode: "true" } });
    expect(r.outputs[0]).not.toBe(doc.id);
    expect(await e.read(doc.id)).toEqual(bytes);
  });

  test("running an op with no inputs → E_NO_SELECTION", async () => {
    await expect(engineUnderTest().run({ op: "redact", inputs: [], options: {} })).rejects.toMatchObject({
      code: "E_NO_SELECTION",
    });
  });
});
