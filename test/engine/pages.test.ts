import * as mupdf from "mupdf";
import { describe, expect, test } from "vitest";
import type { MergeOptions, SplitOptions } from "../../src/contracts.ts";
import { fixtures, numbered } from "../fixtures.ts";
import { assertValidPdf, popplerPageCount, popplerText } from "../oracles.ts";
import { engineUnderTest, failed } from "./harness.ts";

const firstLine = (bytes: Uint8Array, page: number) => popplerText(bytes, page).trim().split("\n")[0];

async function merge(inputs: Uint8Array[], options: MergeOptions = {}) {
  const e = engineUnderTest();
  const ids = [];
  for (const b of inputs) ids.push((await e.load(b)).id);
  const result = await e.run({ op: "merge", inputs: ids, options });
  return { result, out: await e.read(result.outputs[0]!) };
}

async function split(input: Uint8Array, options: SplitOptions) {
  const e = engineUnderTest();
  const doc = await e.load(input);
  const result = await e.run({ op: "split", inputs: [doc.id], options });
  return { result, outs: await Promise.all(result.outputs.map((id) => e.read(id))) };
}

describe("merge", () => {
  test("concatenates inputs in order by default", async () => {
    const { result, out } = await merge([fixtures.multiPage!(), fixtures.plain!()]);
    expect(failed(result)).toEqual([]);
    expect(result.outputs).toHaveLength(1);
    expect(popplerPageCount(out)).toBe(3);
    expect(popplerText(out, 1)).toContain("Public intro");
    expect(popplerText(out, 2)).toContain("Page two has no secret");
    expect(popplerText(out, 3)).toContain("Public intro");
    assertValidPdf(out);
  });

  test("follows an explicit page order, drops pages left out, and adds rotation", async () => {
    const { result, out } = await merge([numbered(3), numbered(2)], {
      pages: [
        { input: 1, page: 1 },
        { input: 0, page: 2, rotate: 90 },
        { input: 0, page: 0 },
      ],
    });
    expect(failed(result)).toEqual([]);
    expect(popplerPageCount(out)).toBe(3);
    expect([1, 2, 3].map((p) => firstLine(out, p))).toEqual(["Page 2 of 2", "Page 3 of 3", "Page 1 of 3"]);
    const doc = new mupdf.PDFDocument(out);
    expect(doc.findPage(1).get("Rotate").asNumber()).toBe(90);
    expect(doc.findPage(0).get("Rotate").isNull() || doc.findPage(0).get("Rotate").asNumber() === 0).toBe(true);
    doc.destroy();
  });

  test("rotation adds to a page's existing rotation", async () => {
    const { out } = await merge([fixtures.rotated!()], { pages: [{ input: 0, page: 0, rotate: 270 }] });
    const doc = new mupdf.PDFDocument(out);
    expect(doc.findPage(0).get("Rotate").asNumber()).toBe(0);
    doc.destroy();
  });

  test("an empty page list → E_NO_SELECTION", async () => {
    await expect(merge([fixtures.plain!()], { pages: [] })).rejects.toMatchObject({ code: "E_NO_SELECTION" });
  });

  test("a page that doesn't exist → E_BAD_OPTIONS", async () => {
    await expect(merge([fixtures.plain!()], { pages: [{ input: 0, page: 3 }] })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
    await expect(merge([fixtures.plain!()], { pages: [{ input: 2, page: 0 }] })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
  });

  test("a locked input → E_PASSWORD_REQUIRED", async () => {
    await expect(merge([fixtures.plain!(), fixtures.encrypted!()])).rejects.toMatchObject({ code: "E_PASSWORD_REQUIRED" });
  });
});

describe("split", () => {
  test("by ranges: one output per range", async () => {
    const { result, outs } = await split(numbered(5), { by: "ranges", ranges: "1-2,4,5-" });
    expect(failed(result)).toEqual([]);
    expect(outs.map((o) => popplerPageCount(o))).toEqual([2, 1, 1]);
    expect(firstLine(outs[0]!, 2)).toBe("Page 2 of 5");
    expect(firstLine(outs[1]!, 1)).toBe("Page 4 of 5");
    expect(firstLine(outs[2]!, 1)).toBe("Page 5 of 5");
    for (const o of outs) assertValidPdf(o);
  });

  test("every N pages: the last part takes the remainder", async () => {
    const { outs } = await split(numbered(5), { by: "every", n: 2 });
    expect(outs.map((o) => popplerPageCount(o))).toEqual([2, 2, 1]);
    expect(firstLine(outs[2]!, 1)).toBe("Page 5 of 5");
  });

  test("one file per page", async () => {
    const { result, outs } = await split(numbered(3), { by: "page" });
    expect(outs.map((o) => firstLine(o, 1))).toEqual(["Page 1 of 3", "Page 2 of 3", "Page 3 of 3"]);
    expect(result.report.checks.find((c) => c.id === "page-total")).toMatchObject({ pass: true });
  });

  test("bad ranges and bad N → E_BAD_OPTIONS", async () => {
    await expect(split(numbered(3), { by: "ranges", ranges: "2-9" })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
    await expect(split(numbered(3), { by: "every", n: 0 })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
  });

  test("a 200-page file splits per page in reasonable time", async () => {
    const t0 = performance.now();
    const { outs } = await split(fixtures.large!(), { by: "page" });
    expect(outs).toHaveLength(200);
    expect(firstLine(outs[199]!, 1)).toBe("Page 200 of 200");
    expect(performance.now() - t0).toBeLessThan(30_000);
  });
});
