import { describe, expect, test } from "vitest";
import { parseRanges } from "../../src/ranges.ts";

describe("parseRanges (1-based input, 0-based output)", () => {
  test("SPEC example: 1-3,5,7- of 10", () => {
    expect(parseRanges("1-3,5,7-", 10)).toEqual([[0, 1, 2], [4], [6, 7, 8, 9]]);
  });

  test("open start, spaces, single pages", () => {
    expect(parseRanges(" -2 , 4 ", 5)).toEqual([[0, 1], [3]]);
  });

  test("a range covering one page", () => {
    expect(parseRanges("3-3", 3)).toEqual([[2]]);
  });

  test.each(["0", "5-3", "11", "", " , ", "a", "1-2-3", "2.5", "1,,2"])("rejects %j with E_BAD_OPTIONS", (spec) => {
    expect(() => parseRanges(spec, 10)).toThrow(expect.objectContaining({ code: "E_BAD_OPTIONS" }));
  });
});
