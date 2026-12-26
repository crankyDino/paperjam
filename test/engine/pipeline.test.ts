import { describe, expect, test } from "vitest";
import { rasteriseImageOptions, runPipeline } from "../../src/pipeline.ts";
import { SECRET, boxesFor, fixtures, mupdfText, numbered } from "../fixtures.ts";
import { pdfinfo, popplerPageCount, popplerText, tools } from "../oracles.ts";
import { engineUnderTest } from "./harness.ts";

describe("runPipeline", () => {
  test.skipIf(!tools.pdfinfo)("redact → encrypt: the encrypted output has no secret", async () => {
    const e = engineUnderTest();
    const bytes = fixtures.plain!();
    const doc = await e.load(bytes.slice());
    const r = await runPipeline(e, [doc.id], [
      { op: "encrypt", options: { userPassword: "u", ownerPassword: "o" } },
      { op: "redact", options: { boxes: { 0: boxesFor(bytes, 0, SECRET) }, mode: "true" } },
    ]);
    expect(r.ok).toBe(true);
    expect(r.reports.map((x) => x.op)).toEqual(["redact", "encrypt"]);
    const out = await e.read(r.outputs[0]!);
    expect(pdfinfo(out, "u")).toMatch(/algorithm:AES-256/);
    expect(popplerText(out, undefined, "u")).toContain("Public intro");
    expect(popplerText(out, undefined, "u")).not.toContain(SECRET);
  });

  test("only the final outputs survive; intermediates are released, inputs kept", async () => {
    const e = engineUnderTest();
    const doc = await e.load(fixtures.plain!());
    const seen: string[] = [];
    const r = await runPipeline(e, [doc.id], [{ op: "redact", options: { boxes: {}, mode: "true" } }, { op: "compress", options: { preset: "lossless" } }], {
      onStep: (s) => seen.push(...s.outputs),
    });
    const intermediate = seen.find((id) => !r.outputs.includes(id))!;
    expect(intermediate).toBeDefined();
    await expect(e.read(intermediate)).rejects.toMatchObject({ code: "E_UNEXPECTED" });
    expect((await e.read(doc.id)).length).toBeGreaterThan(0);
    expect((await e.read(r.outputs[0]!)).length).toBeGreaterThan(0);
  });

  test("redact → rasterise (belt and braces): no text at all, boxes still black", async () => {
    const e = engineUnderTest();
    const bytes = fixtures.plain!();
    const doc = await e.load(bytes.slice());
    const r = await runPipeline(e, [doc.id], [
      { op: "rasterise", options: { dpi: 100 } },
      { op: "redact", options: { boxes: { 0: boxesFor(bytes, 0, SECRET) }, mode: "true" } },
    ]);
    expect(r.ok).toBe(true);
    const out = await e.read(r.outputs[0]!);
    expect(mupdfText(out).trim()).toBe("");
    expect(r.reports.find((x) => x.op === "redact")!.report.checks.find((c) => c.id === "boxes-black")!.pass).toBe(true);
  });

  test("decrypt → split → compress: every part is processed", async () => {
    const e = engineUnderTest();
    const doc = await e.load(fixtures.encrypted!());
    const r = await runPipeline(e, [doc.id], [
      { op: "compress", options: { preset: "lossless" } },
      { op: "split", options: { by: "page" } },
      { op: "decrypt", options: { password: "pw" } },
    ]);
    expect(r.ok).toBe(true);
    expect(r.outputs).toHaveLength(1); // the encrypted fixture has one page
    expect(r.reports.map((x) => x.op)).toEqual(["decrypt", "split", "compress"]);
  });

  test("merge collects every input; without merge each input runs separately", async () => {
    const e = engineUnderTest();
    const a = await e.load(numbered(2));
    const b = await e.load(numbered(3));
    const merged = await runPipeline(e, [a.id, b.id], [{ op: "merge", options: {} }]);
    expect(merged.outputs).toHaveLength(1);
    expect(popplerPageCount(await e.read(merged.outputs[0]!))).toBe(5);
    const each = await runPipeline(e, [a.id, b.id], [{ op: "compress", options: { preset: "lossless" } }]);
    expect(await Promise.all(each.outputs.map(async (id) => popplerPageCount(await e.read(id))))).toEqual([2, 3]);
  });

  test("an invalid chain is refused before anything runs", async () => {
    const e = engineUnderTest();
    const doc = await e.load(fixtures.plain!());
    await expect(runPipeline(e, [doc.id], [{ op: "merge", options: {} }, { op: "split", options: { by: "page" } }])).rejects.toMatchObject({
      code: "E_BAD_OPTIONS",
    });
  });

  test.each(["compress", "scrub", "encrypt"] as const)("rasterise → %s is refused before anything runs: rasterise is terminal", async (after) => {
    const e = engineUnderTest();
    const doc = await e.load(fixtures.plain!());
    const made: string[] = [];
    await expect(
      runPipeline(e, [doc.id], [{ op: "rasterise", options: { dpi: 30 } }, { op: after, options: {} }], { onStep: (s) => made.push(...s.outputs) }),
    ).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
    expect(made).toEqual([]);
  });

  test("a failing step releases what it made so far and rethrows", async () => {
    const e = engineUnderTest();
    const doc = await e.load(fixtures.encrypted!());
    const made: string[] = [];
    await expect(
      runPipeline(e, [doc.id], [{ op: "decrypt", options: { password: "pw" } }, { op: "encrypt", options: { ownerPassword: "" } }], {
        onStep: (s) => made.push(...s.outputs),
      }),
    ).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
    for (const id of made) await expect(e.read(id)).rejects.toMatchObject({ code: "E_UNEXPECTED" });
  });

  test("progress runs from 0 to 1 across all steps", async () => {
    const e = engineUnderTest();
    const doc = await e.load(numbered(3));
    const seen: number[] = [];
    await runPipeline(e, [doc.id], [{ op: "rasterise", options: { dpi: 30 } }, { op: "redact", options: { boxes: {}, mode: "true" } }], {
      onProgress: (p) => seen.push(p),
    });
    expect([...seen].sort((x, y) => x - y)).toEqual(seen);
    expect(seen.at(-1)).toBe(1);
    expect(seen[0]).toBeLessThan(0.5);
  });
});

// What the UI's "Rasterise" step hands the user: the chain's final PDF,
// exported page by page as image files with the rasterise settings.
describe("rasterise as image files (exportImages with rasteriseImageOptions)", () => {
  const PDF = new TextEncoder().encode("%PDF");
  const startsWith = (b: Uint8Array, sig: number[]) => sig.every((v, i) => b[i] === v);
  const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const JPEG_SIG = [0xff, 0xd8, 0xff];

  test("PNG: one real PNG per page at dpi / 72 pixels per point, no PDF", async () => {
    const e = engineUnderTest();
    const doc = await e.load(numbered(3));
    const page = await e.render(doc.id, 0, 1);
    const imgs = await e.exportImages(doc.id, rasteriseImageOptions({ dpi: 144, format: "png" }));
    expect(imgs.map((i) => [i.page, i.ext])).toEqual([[0, "png"], [1, "png"], [2, "png"]]);
    for (const img of imgs) {
      expect(startsWith(img.bytes, PNG_SIG)).toBe(true);
      expect(startsWith(img.bytes, [...PDF])).toBe(false);
      expect(Math.abs(img.width - page.width * 2)).toBeLessThanOrEqual(1);
      expect(Math.abs(img.height - page.height * 2)).toBeLessThanOrEqual(1);
    }
  });

  test("JPEG: real JPEG bytes, lower quality makes a smaller file, no PDF", async () => {
    const e = engineUnderTest();
    const doc = await e.load(fixtures.plain!());
    const [hi] = await e.exportImages(doc.id, rasteriseImageOptions({ dpi: 100, format: "jpeg", jpegQuality: 0.95 }));
    const [lo] = await e.exportImages(doc.id, rasteriseImageOptions({ dpi: 100, format: "jpeg", jpegQuality: 0.3 }));
    for (const img of [hi!, lo!]) {
      expect(img.ext).toBe("jpg");
      expect(startsWith(img.bytes, JPEG_SIG)).toBe(true);
      expect(startsWith(img.bytes, [...PDF])).toBe(false);
    }
    expect(lo!.bytes.length).toBeLessThan(hi!.bytes.length);
  });
});
