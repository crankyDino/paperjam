import { describe, expect, test } from "vitest";
import { ERROR_CODES } from "../../src/contracts.ts";
import { EngineError } from "../../src/engine/errors.ts";
import { ACTIONS, CATALOGUE, toAppError } from "../../src/errors.ts";

describe("error catalogue (CI gate, SPEC §8.2)", () => {
  test.each(ERROR_CODES)("%s has a title, a hint and known actions", (code) => {
    const entry = CATALOGUE[code];
    expect(entry.title.trim()).not.toBe("");
    expect(entry.hint.trim()).not.toBe("");
    for (const a of entry.actions) expect(ACTIONS).toContain(a);
  });

  test("matches the SPEC §8.2 wording for the user-facing titles", () => {
    expect(CATALOGUE.E_NOT_PDF.title).toBe("That file isn't a PDF");
    expect(CATALOGUE.E_PASSWORD_WRONG.title).toBe("Wrong password");
    expect(CATALOGUE.E_WORKER_CRASH.title).toBe("The engine stopped unexpectedly");
    expect(CATALOGUE.E_WORKER_CRASH.actions).toEqual(["retry", "open-logs"]);
    expect(CATALOGUE.E_WASM_INIT.severity).toBe("fatal");
  });
});

describe("toAppError", () => {
  test("an EngineError becomes its catalogue entry, keeping the op", () => {
    const e = toAppError(new EngineError("E_PASSWORD_WRONG", { op: "decrypt" }));
    expect(e).toMatchObject({
      code: "E_PASSWORD_WRONG",
      title: "Wrong password",
      hint: "Check caps lock and try again",
      actions: ["enter-password"],
      op: "decrypt",
      severity: "error",
    });
  });

  test.each([new Error("boom"), "a string", undefined, { code: "NOT_A_CODE" }])("anything else → E_UNEXPECTED (%s)", (x) => {
    expect(toAppError(x).code).toBe("E_UNEXPECTED");
  });

  test("the cause is kept for verbose logs only, as name/message/stack", () => {
    const cause = new Error("raw mupdf message");
    const e = toAppError(new EngineError("E_PDF_CORRUPT", { cause }));
    expect(e.cause).toMatchObject({ name: "Error", message: "raw mupdf message" });
  });
});
