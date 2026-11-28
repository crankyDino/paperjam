// Renders docs/error-codes.md from the catalogue, so the reference can't
// drift: test/unit/docs.test.ts fails if the committed file is stale.
// Regenerate with `bun run docs:errors`.

import { writeFileSync } from "node:fs";
import { ERROR_CODES } from "../src/contracts.ts";
import { CATALOGUE } from "../src/errors.ts";

export function renderErrorCodes(): string {
  const rows = ERROR_CODES.map((code) => {
    const e = CATALOGUE[code];
    return `| \`${code}\` | ${e.severity} | ${e.title} | ${e.hint} | ${e.actions.join(", ") || "–"} |`;
  });
  return [
    "# Error codes",
    "",
    "<!-- Generated from src/errors.ts by `bun run docs:errors`. Do not edit by hand. -->",
    "",
    "Every failure the app shows has one of these codes. The code appears under **Details** on a message and in the log (`code=`).",
    "",
    "| Code | Severity | Message | What you can do | Actions |",
    "|---|---|---|---|---|",
    ...rows,
    "",
  ].join("\n");
}

if (import.meta.main) writeFileSync("docs/error-codes.md", renderErrorCodes());
