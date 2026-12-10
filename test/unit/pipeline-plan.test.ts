import { describe, expect, test } from "vitest";
import type { OpName } from "../../src/contracts.ts";
import { planPipeline } from "../../src/pipeline.ts";

const steps = (...ops: OpName[]) => ops.map((op) => ({ op, options: {} }));
const order = (...ops: OpName[]) => {
  const p = planPipeline(steps(...ops));
  return p.ok ? p.steps.map((s) => s.op) : p;
};

describe("planPipeline", () => {
  test("puts ops into the SPEC §5.3 order", () => {
    expect(order("encrypt", "redact", "decrypt")).toEqual(["decrypt", "redact", "encrypt"]);
    expect(order("compress", "rasterise", "redact", "decrypt", "encrypt")).toEqual(["decrypt", "redact", "rasterise", "compress", "encrypt"]);
    expect(order("compress", "merge", "decrypt")).toEqual(["decrypt", "merge", "compress"]);
    expect(order("compress", "split")).toEqual(["split", "compress"]);
  });

  test("crop runs after merge/split and before redact; scrub is last but for encrypt", () => {
    expect(order("encrypt", "scrub", "compress", "crop", "decrypt")).toEqual(["decrypt", "crop", "compress", "scrub", "encrypt"]);
    expect(order("scrub", "crop")).toEqual(["crop", "scrub"]);
  });

  test("keeps each step's options", () => {
    const p = planPipeline([{ op: "compress", options: { preset: "small" } }, { op: "decrypt", options: { password: "x" } }]);
    expect(p.ok && p.steps).toEqual([{ op: "decrypt", options: { password: "x" } }, { op: "compress", options: { preset: "small" } }]);
  });

  test("an empty pipeline is not runnable", () => {
    expect(planPipeline([])).toMatchObject({ ok: false, code: "E_NO_SELECTION" });
  });

  test.each([
    [["compress", "compress"], ["compress"]],
    [["merge", "split"], ["merge", "split"]],
    [["split", "redact"], ["redact", "split"]],
    [["merge", "redact"], ["merge", "redact"]],
    [["crop", "split"], ["crop", "split"]],
    [["merge", "crop"], ["merge", "crop"]],
    [["crop", "redact"], ["crop", "redact"]],
  ] as [OpName[], OpName[]][])("rejects %j, naming the conflicting ops", (ops, conflict) => {
    const p = planPipeline(steps(...ops));
    expect(p).toMatchObject({ ok: false, code: "E_BAD_OPTIONS" });
    expect(!p.ok && [...p.conflict].sort()).toEqual([...conflict].sort());
    expect(!p.ok && p.reason.length).toBeGreaterThan(0);
  });
});
