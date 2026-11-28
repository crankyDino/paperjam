import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { renderErrorCodes } from "../../build/error-codes.ts";

test("docs/error-codes.md is up to date with the catalogue (run `bun run docs:errors`)", () => {
  expect(readFileSync("docs/error-codes.md", "utf8")).toBe(renderErrorCodes());
});
