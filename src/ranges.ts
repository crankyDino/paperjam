// Page-range syntax for split (SPEC §6.5): "1-3,5,7-". 1-based in, 0-based out.

import { EngineError } from "./engine/errors.ts";

const PART = /^(\d+)?\s*(-)?\s*(\d+)?$/;

export function parseRanges(spec: string, pageCount: number): number[][] {
  const bad = (msg: string) => new EngineError("E_BAD_OPTIONS", { op: "split", msg });
  const parts = spec.split(",").map((p) => p.trim());
  if (parts.length === 0 || parts.every((p) => p === "")) throw bad("empty range");
  return parts.map((p) => {
    const m = PART.exec(p);
    if (!p || !m || (!m[1] && !m[3])) throw bad("unreadable range");
    const [, a, dash, b] = m;
    if (!dash && b) throw bad("unreadable range");
    const from = a ? Number(a) : 1;
    const to = dash ? (b ? Number(b) : pageCount) : from;
    if (from < 1 || to > pageCount || from > to) throw bad("range out of bounds");
    return Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i);
  });
}
