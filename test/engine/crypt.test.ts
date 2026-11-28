import { describe, expect, test } from "vitest";
import type { EncryptOptions } from "../../src/contracts.ts";
import { SECRET, boxesFor, fixtures } from "../fixtures.ts";
import { assertValidPdf, pdfinfo, popplerPageCount, popplerText, tools } from "../oracles.ts";
import { engineUnderTest, failed } from "./harness.ts";

const encryption = (bytes: Uint8Array, pw?: string) => /^Encrypted:\s+(.*)$/m.exec(pdfinfo(bytes, pw))?.[1] ?? "";

async function encrypt(bytes: Uint8Array, options: EncryptOptions) {
  const e = engineUnderTest();
  const doc = await e.load(bytes);
  const result = await e.run({ op: "encrypt", inputs: [doc.id], options });
  return { e, result, out: await e.read(result.outputs[0]!) };
}

async function decrypt(bytes: Uint8Array, password: string) {
  const e = engineUnderTest();
  const doc = await e.load(bytes);
  const result = await e.run({ op: "decrypt", inputs: [doc.id], options: { password } });
  return { e, result, out: await e.read(result.outputs[0]!) };
}

describe.skipIf(!tools.pdfinfo)("encrypt", () => {
  test("AES-256 with a user password: locked without it, opens with it", async () => {
    const { e, result, out } = await encrypt(fixtures.multiPage!(), { userPassword: "user-pw", ownerPassword: "owner-pw" });
    expect(failed(result)).toEqual([]);
    expect(encryption(out, "user-pw")).toMatch(/^yes .*algorithm:AES-256\)$/);
    expect(pdfinfo(out)).toMatch(/Incorrect password/);
    expect(popplerPageCount(out, "user-pw")).toBe(2);
    expect(popplerText(out, 1, "user-pw")).toContain("Public intro");
    expect((await e.load(out)).needsPassword).toBe(true);
    assertValidPdf(out, "user-pw");
  });

  test("permissions are what was granted (default: none)", async () => {
    const none = await encrypt(fixtures.plain!(), { ownerPassword: "o" });
    expect(encryption(none.out)).toBe("yes (print:no copy:no change:no addNotes:no algorithm:AES-256)");
    const some = await encrypt(fixtures.plain!(), { ownerPassword: "o", permissions: ["print", "copy"] });
    expect(encryption(some.out)).toBe("yes (print:yes copy:yes change:no addNotes:no algorithm:AES-256)");
    const all = await encrypt(fixtures.plain!(), { ownerPassword: "o", permissions: ["print", "copy", "modify", "annotate"] });
    expect(encryption(all.out)).toBe("yes (print:yes copy:yes change:yes addNotes:yes algorithm:AES-256)");
  });

  test("without a user password the file opens, but is still encrypted", async () => {
    const { e, out } = await encrypt(fixtures.plain!(), { ownerPassword: "o" });
    expect((await e.load(out)).needsPassword).toBe(false);
    expect(popplerText(out)).toContain("Public intro");
  });

  test("a missing owner password, or a comma in a password → E_BAD_OPTIONS", async () => {
    await expect(encrypt(fixtures.plain!(), { ownerPassword: "" })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
    await expect(encrypt(fixtures.plain!(), { ownerPassword: "a,b" })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
    await expect(encrypt(fixtures.plain!(), { ownerPassword: "o", userPassword: "x,y" })).rejects.toMatchObject({ code: "E_BAD_OPTIONS" });
  });

  test("passwords never appear in the report", async () => {
    const { result } = await encrypt(fixtures.plain!(), { userPassword: "PW-CANARY-1", ownerPassword: "PW-CANARY-2" });
    expect(JSON.stringify(result)).not.toMatch(/PW-CANARY/);
  });
});

describe.skipIf(!tools.pdfinfo)("decrypt", () => {
  test("with the user password: output is not encrypted and keeps its text", async () => {
    const { result, out } = await decrypt(fixtures.encrypted!(), "pw");
    expect(failed(result)).toEqual([]);
    expect(encryption(out)).toBe("no");
    expect(popplerText(out)).toContain("Public intro");
    assertValidPdf(out);
  });

  test("with the owner password", async () => {
    const { out } = await decrypt(fixtures.encrypted!(), "owner");
    expect(encryption(out)).toBe("no");
  });

  test("a wrong password → E_PASSWORD_WRONG", async () => {
    await expect(decrypt(fixtures.encrypted!(), "nope")).rejects.toMatchObject({ code: "E_PASSWORD_WRONG", op: "decrypt" });
  });

  test("user password on a file whose owner blocked changes → E_PERMISSION_DENIED; owner password works", async () => {
    const locked = (await encrypt(fixtures.plain!(), { userPassword: "u", ownerPassword: "o", permissions: ["print"] })).out;
    await expect(decrypt(locked, "u")).rejects.toMatchObject({ code: "E_PERMISSION_DENIED" });
    expect(encryption((await decrypt(locked, "o")).out)).toBe("no");
  });

  test("decrypt, then redact: the legacy password flow", async () => {
    const e = engineUnderTest();
    const bytes = fixtures.encrypted!();
    const locked = await e.load(bytes);
    const open = await e.run({ op: "decrypt", inputs: [locked.id], options: { password: "pw" } });
    const r = await e.run({
      op: "redact",
      inputs: [open.outputs[0]!],
      options: { boxes: { 0: boxesFor(bytes, 0, SECRET, "pw") }, mode: "true" },
    });
    expect(failed(r)).toEqual([]);
    expect(popplerText(await e.read(r.outputs[0]!))).not.toContain(SECRET);
  });
});
