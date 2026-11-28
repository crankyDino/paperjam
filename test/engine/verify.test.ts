// The verifier is the last line of defence, so it gets its own negative
// tests: hand it outputs that are known to be bad and expect failures.
// (A redact run that works can't produce these, so they can't go through
// Engine.run.)

import { describe, expect, test } from "vitest";
import { verifyRedaction } from "../../src/engine/verify/redaction.ts";
import { SECRET, boxesFor, fixtures } from "../fixtures.ts";

describe("redaction verifier catches failures", () => {
  test("an unredacted file fails the under-box and black-box checks, and warns about the leak", () => {
    const bytes = fixtures.plain!();
    const r = verifyRedaction({
      output: bytes,
      mode: "true",
      boxes: new Map([[0, boxesFor(bytes, 0, SECRET)]]),
      redactedStrings: [SECRET],
      expectedPageCount: 1,
    });
    const failedIds = r.checks.filter((c) => !c.pass).map((c) => c.id);
    expect(failedIds).toEqual(expect.arrayContaining(["text-under-boxes", "boxes-black"]));
    expect(r.warnings.map((w) => w.code)).toEqual(["E_REDACT_LEAK"]);
  });

  test("hidden data in the output fails the metadata check", () => {
    const r = verifyRedaction({ output: fixtures.hiddenData!(), mode: "true", boxes: new Map(), redactedStrings: [], expectedPageCount: 1 });
    expect(r.checks.find((c) => c.id === "hidden-data")!.pass).toBe(false);
  });

  test("wrong page count fails", () => {
    const r = verifyRedaction({ output: fixtures.plain!(), mode: "true", boxes: new Map(), redactedStrings: [], expectedPageCount: 2 });
    expect(r.checks.find((c) => c.id === "page-count")!.pass).toBe(false);
  });

  test("flatten mode: any text at all fails", () => {
    const r = verifyRedaction({ output: fixtures.plain!(), mode: "flatten", boxes: new Map(), redactedStrings: [], expectedPageCount: 1 });
    expect(r.checks.find((c) => c.id === "no-text")!.pass).toBe(false);
  });
});
