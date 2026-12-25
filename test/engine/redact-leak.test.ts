
import { describe, expect, test } from "vitest";
import { boxesFor, fixtures, SECRET } from "../fixtures.ts";
import { engineUnderTest, failed } from "./harness.ts";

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
