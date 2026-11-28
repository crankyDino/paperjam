import { describe, expect, test } from "vitest";
import { crc32, zip } from "../../src/zip.ts";
import { tools, unzipEntry, unzipList } from "../oracles.ts";

const enc = (s: string) => new TextEncoder().encode(s);

describe("crc32", () => {
  test("standard check value", () => {
    expect(crc32(enc("123456789"))).toBe(0xcbf43926);
  });
  test("empty input", () => {
    expect(crc32(new Uint8Array())).toBe(0);
  });
});

describe.skipIf(!tools.unzip)("zip (checked with unzip)", () => {
  test("unzip lists every entry and its integrity test passes", () => {
    const z = zip([
      { name: "part-1.pdf", bytes: enc("%PDF-1 one") },
      { name: "part-2.pdf", bytes: enc("%PDF-1 two") },
      { name: "part-3.pdf", bytes: new Uint8Array(70_000).fill(7) },
    ]);
    const r = unzipList(z);
    expect(r.ok).toBe(true);
    expect(r.names).toEqual(["part-1.pdf", "part-2.pdf", "part-3.pdf"]);
    expect(new TextDecoder().decode(unzipEntry(z, "part-2.pdf"))).toBe("%PDF-1 two");
    expect(unzipEntry(z, "part-3.pdf")).toEqual(new Uint8Array(70_000).fill(7));
  });

  test("non-ASCII names survive", () => {
    const r = unzipList(zip([{ name: "résumé-1.pdf", bytes: enc("x") }]));
    expect(r.ok).toBe(true);
    expect(r.names).toEqual(["résumé-1.pdf"]);
  });

  test("an empty archive is valid", () => {
    const z = zip([]);
    expect(z.length).toBe(22); // end-of-central-directory record only
  });
});
