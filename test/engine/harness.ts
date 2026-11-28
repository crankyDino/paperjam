// S1 seam: everything goes through the public Engine (router over the
// in-process engine), exactly as the UI would call it, minus the worker.

import { createLocalEngine } from "../../src/engine/local.ts";
import { createRouter } from "../../src/router.ts";
import type { Engine, OpResult, Rect } from "../../src/contracts.ts";

export function engineUnderTest(): Engine {
  return createRouter({ local: createLocalEngine() });
}

/** Load `bytes`, run one op on it, return the result and the first output's bytes. */
export async function runOn<O>(
  engine: Engine,
  bytes: Uint8Array,
  op: Parameters<Engine["run"]>[0]["op"],
  options: O,
): Promise<{ result: OpResult; out: Uint8Array }> {
  const doc = await engine.load(bytes.slice());
  const result = await engine.run({ op, inputs: [doc.id], options });
  return { result, out: await engine.read(result.outputs[0]!) };
}

export const failed = (r: OpResult) => r.report.checks.filter((c) => !c.pass);
export const boxesOn = (page: number, rects: Rect[]) => ({ [page]: rects });
