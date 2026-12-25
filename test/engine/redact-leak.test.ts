
import * as mupdf from "mupdf";
import { describe, expect, test } from "vitest";
import { boxesFor, fixtures, SECRET } from "../fixtures.ts";
import { engineUnderTest, failed } from "./harness.ts";

/** Two distinct secrets, each mentioned twice on the same page. */
function twoLeaksFixture(): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  const res = doc.addObject({ Font: { F1: font } });
  const line = (x: number, y: number, s: string) => `BT /F1 12 Tf ${x} ${y} Td (${s}) Tj ET\n`;
  const content =
    line(72, 700, "First mention: ALPHA-1111") +
    line(72, 680, "Second mention: ALPHA-1111") +
    line(72, 660, "First mention: BETA-2222") +
    line(72, 640, "Second mention: BETA-2222");
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, res, content));
  const out = doc.saveToBuffer("").asUint8Array().slice();
  doc.destroy();
  return out;
}

describe("redact leak warning: match locations", () => {
  test("E_REDACT_LEAK carries page + rect for each leftover occurrence", async () => {
    const e = engineUnderTest();
    const bytes = fixtures.repeated!();
    const doc = await e.load(bytes);
    const r = await e.run({ op: "redact", inputs: [doc.id], options: { boxes: { 0: [boxesFor(bytes, 0, SECRET)[0]!] }, mode: "true" } });
    expect(failed(r)).toEqual([]);
    const leak = r.report.warnings.find((w) => w.code === "E_REDACT_LEAK");
    expect(leak).toBeDefined();
    expect(leak!.matches).toBeDefined();
    expect(leak!.matches!.length).toBeGreaterThan(0);
    const m = leak!.matches![0]!;
    expect(m.page).toBe(0);
    expect(m.rects.length).toBeGreaterThan(0);
    const rect = m.rects[0]!;
    expect(rect.every((n) => Number.isFinite(n))).toBe(true);
    expect(rect[2]).toBeGreaterThan(rect[0]);
    expect(rect[3]).toBeGreaterThan(rect[1]);
  });
});

describe("redact leak warning: several distinct leaks merge into one", () => {
  test("two different leftover secrets still produce a single E_REDACT_LEAK warning, with both locations", async () => {
    const e = engineUnderTest();
    const bytes = twoLeaksFixture();
    const doc = await e.load(bytes);
    // Redact only the FIRST mention of each secret, leaving the second of each to leak.
    const r = await e.run({
      op: "redact",
      inputs: [doc.id],
      options: {
        boxes: { 0: [boxesFor(bytes, 0, "ALPHA-1111")[0]!, boxesFor(bytes, 0, "BETA-2222")[0]!] },
        mode: "true",
      },
    });
    expect(failed(r)).toEqual([]);
    const leaks = r.report.warnings.filter((w) => w.code === "E_REDACT_LEAK");
    expect(leaks).toHaveLength(1);
    const leak = leaks[0]!;
    expect(leak.detail).toContain("ALPHA-1111");
    expect(leak.detail).toContain("BETA-2222");
    expect(leak.matches).toBeDefined();
    // One leftover occurrence per secret, both on page 0.
    expect(leak.matches!.length).toBe(2);
    expect(leak.matches!.every((m) => m.page === 0)).toBe(true);
    const totalRects = leak.matches!.reduce((n, m) => n + m.rects.length, 0);
    expect(totalRects).toBe(2);
  });
});
