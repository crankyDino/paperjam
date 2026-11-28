// Log privacy (SPEC §8.4, §9): run ops through the logged engine with a
// canary document and assert no canary ever reaches the log, in simple or
// verbose mode. Grows with every op.

import { describe, expect, test } from "vitest";
import { createLocalEngine } from "../../src/engine/local.ts";
import { DEFAULT_SETTINGS, createLogger, type Logger } from "../../src/log.ts";
import { createRouter } from "../../src/router.ts";
import { CANARY, SECRET, boxesFor, fixtures } from "../fixtures.ts";

function loggedEngine(verbose: boolean): { engine: ReturnType<typeof createRouter>; log: Logger } {
  const settings = { ...DEFAULT_SETTINGS, verbose };
  const log = createLogger({ settings: () => settings });
  return { engine: createRouter({ local: createLocalEngine(), logger: log }), log };
}

async function everyOp(engine: ReturnType<typeof createRouter>) {
  const bytes = fixtures.canary!();
  const doc = await engine.load(bytes.slice());
  await engine.run({ op: "redact", inputs: [doc.id], options: { boxes: { 0: boxesFor(bytes, 0, CANARY.text) }, mode: "true" } });
  await engine.run({ op: "redact", inputs: [doc.id], options: { boxes: {}, mode: "flatten" } });
  await engine.run({ op: "rasterise", inputs: [doc.id], options: { dpi: 50 } });
  const locked = await engine.run({
    op: "encrypt",
    inputs: [doc.id],
    options: { userPassword: CANARY.password, ownerPassword: CANARY.password + "-owner", permissions: ["modify"] },
  });
  await engine.run({ op: "decrypt", inputs: locked.outputs, options: { password: CANARY.password } });
  await engine.run({ op: "decrypt", inputs: locked.outputs, options: { password: CANARY.password + "-wrong" } }).catch(() => {});
  await engine.run({ op: "encrypt", inputs: [doc.id], options: { ownerPassword: CANARY.password + ",comma" } }).catch(() => {});
  await engine.run({ op: "merge", inputs: [doc.id, doc.id], options: {} });
  await engine.run({ op: "split", inputs: [doc.id], options: { by: "page" } });
  await engine.run({ op: "compress", inputs: [doc.id], options: { preset: "small" } });
  // Errors, too: a failing load and an op on a released doc.
  await engine.load(new TextEncoder().encode(`${CANARY.text} not a pdf`)).catch(() => {});
  await engine.release(doc.id);
  await engine.run({ op: "rasterise", inputs: [doc.id], options: {} }).catch(() => {});
}

describe.each([false, true])("log privacy (verbose=%s)", (verbose) => {
  test("no canary text, name or password in the log", async () => {
    const { engine, log } = loggedEngine(verbose);
    await everyOp(engine);
    const text = log.export();
    expect(text.length).toBeGreaterThan(0);
    for (const c of Object.values(CANARY)) expect(text).not.toContain(c);
  });
});

describe("what the logged engine records", () => {
  test("file load, op start/done with sizes and timing, and error codes", async () => {
    const { engine, log } = loggedEngine(false);
    const doc = await engine.load(fixtures.plain!());
    await engine.run({ op: "rasterise", inputs: [doc.id], options: { dpi: 50 } });
    await engine.load(new TextEncoder().encode("nope")).catch(() => {});
    const lines = log.entries();
    expect(lines[0]).toMatch(new RegExp(`level=event evt=file.loaded doc=${doc.id} pages=1 size_kb=\\d+$`));
    expect(lines[1]).toMatch(new RegExp(`level=event evt=op.start op=rasterise doc=${doc.id}$`));
    expect(lines[2]).toMatch(/level=event evt=op.done op=rasterise doc=d[0-9a-f]+ in_kb=\d+ out_kb=\d+ ms=\d+$/);
    expect(lines.at(-1)).toMatch(/level=error code=E_NOT_PDF$/);
  });

  test("report warnings are logged by code only", async () => {
    const { engine, log } = loggedEngine(false);
    const bytes = fixtures.repeated!();
    const doc = await engine.load(bytes.slice());
    await engine.run({ op: "redact", inputs: [doc.id], options: { boxes: { 0: [boxesFor(bytes, 0, SECRET)[0]!] }, mode: "true" } });
    expect(log.entries().at(-1)).toMatch(/level=warn code=E_REDACT_LEAK op=redact$/);
    expect(log.export()).not.toContain(SECRET);
  });
});
