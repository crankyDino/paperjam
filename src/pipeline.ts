// Chaining ops (SPEC §5.3). planPipeline is pure (the UI derives validity
// from it); runPipeline drives any Engine and keeps intermediates in it.

import type { DocId, Engine, ErrorCode, ExportImagesOptions, OpName, RasteriseOptions, Report } from "./contracts.ts";
import { appError } from "./errors.ts";

export interface PipelineStep<O = unknown> {
  op: OpName;
  options: O;
}

/** decrypt → merge/split → crop → redact → rasterise → compress → scrub → encrypt.
 *  Rasterise is terminal: CONFLICTS forbids anything ranked after it. */
const RANK: Record<OpName, number> = {
  decrypt: 0,
  merge: 1,
  split: 1,
  crop: 2,
  redact: 3,
  rasterise: 4,
  compress: 5,
  scrub: 6,
  encrypt: 7,
};

export type Plan =
  | { ok: true; steps: PipelineStep[] }
  | { ok: false; code: ErrorCode; conflict: OpName[]; reason: string };

const CONFLICTS: { ops: [OpName, OpName]; reason: string }[] = [
  { ops: ["merge", "split"], reason: "Merge and split can't run together. Run them one after the other." },
  // Boxes are drawn on one file's pages; after merge or split those page
  // numbers point at different pages.
  { ops: ["redact", "split"], reason: "Redact before splitting, as a separate run, so the boxes stay on the right pages." },
  // Crop moves the page origin, so the boxes of any later step would be off.
  { ops: ["crop", "split"], reason: "Crop before splitting, as a separate run, so the boxes stay on the right pages." },
  { ops: ["merge", "crop"], reason: 'Merge first, then use "Keep working on the output" to crop the merged file.' },
  { ops: ["crop", "redact"], reason: "Crop first, as a separate run, then draw the redaction boxes on the cropped pages." },
  { ops: ["merge", "redact"], reason: 'Merge first, then use "Keep working on the output" to redact the merged file.' },
  // The user-facing Rasterise step hands back image files (SPEC §6.4), so no
  // PDF op can follow it. These are all the ops ranked after rasterise.
  ...(
    [
      ["compress", "Compress"],
      ["scrub", "Scrub metadata"],
      ["encrypt", "Encrypt"],
    ] as const
  ).map(([op, name]) => ({
    ops: ["rasterise", op] as [OpName, OpName],
    reason: `Rasterise saves the pages as image files, so nothing can run after it. Remove ${name}, or remove Rasterise.`,
  })),
];

/** Options for exportImages that give the image files the user-facing
 *  Rasterise step produces: `dpi` (default 150) becomes `scale = dpi / 72`. */
export function rasteriseImageOptions(o: RasteriseOptions): Required<Pick<ExportImagesOptions, "format" | "quality" | "scale">> {
  return { format: o.format ?? "jpeg", quality: o.jpegQuality ?? 0.85, scale: (o.dpi ?? 150) / 72 };
}

export function planPipeline(steps: PipelineStep[]): Plan {
  if (steps.length === 0) return { ok: false, code: "E_NO_SELECTION", conflict: [], reason: "Add at least one operation." };
  const ops = steps.map((s) => s.op);
  const dup = ops.find((op, i) => ops.indexOf(op) !== i);
  if (dup) return { ok: false, code: "E_BAD_OPTIONS", conflict: [dup], reason: `"${dup}" is in the list twice. Remove one.` };
  for (const c of CONFLICTS) {
    if (c.ops.every((op) => ops.includes(op))) return { ok: false, code: "E_BAD_OPTIONS", conflict: [...c.ops], reason: c.reason };
  }
  // Array.prototype.sort is stable.
  return { ok: true, steps: [...steps].sort((a, b) => RANK[a.op] - RANK[b.op]) };
}

export interface StepResult {
  op: OpName;
  outputs: DocId[];
  report: Report;
}

export interface PipelineResult {
  outputs: DocId[];
  reports: StepResult[];
  /** Every check of every step passed. */
  ok: boolean;
}

export interface RunOptions {
  onProgress?: (p: number) => void;
  /** Called after each op run (for a step that runs per document, once per document). */
  onStep?: (s: StepResult) => void;
}

/**
 * Run `steps` on `inputs`. merge combines all current documents; every other
 * op runs once per current document (so ops after split run on each part).
 * Inputs are left alone; intermediates are released; only the final outputs
 * stay in the engine.
 */
export async function runPipeline(engine: Engine, inputs: DocId[], steps: PipelineStep[], opts: RunOptions = {}): Promise<PipelineResult> {
  const plan = planPipeline(steps);
  if (!plan.ok) throw appError(plan.code);

  const owned = new Set<DocId>(); // made by this run, not yet released
  const reports: StepResult[] = [];
  let current = [...inputs];

  const release = async (ids: DocId[]) => {
    for (const id of ids) {
      if (!owned.has(id)) continue;
      owned.delete(id);
      await engine.release(id);
    }
  };

  try {
    for (let s = 0; s < plan.steps.length; s++) {
      const step = plan.steps[s]!;
      const batches = step.op === "merge" ? [current] : current.map((id) => [id]);
      const next: DocId[] = [];
      for (let b = 0; b < batches.length; b++) {
        const r = await engine.run({ op: step.op, inputs: batches[b]!, options: step.options }, (p) =>
          opts.onProgress?.((s + (b + p) / batches.length) / plan.steps.length),
        );
        for (const id of r.outputs) owned.add(id);
        const result = { op: step.op, outputs: r.outputs, report: r.report };
        reports.push(result);
        opts.onStep?.(result);
        next.push(...r.outputs);
      }
      await release(current);
      current = next;
    }
  } catch (e) {
    await release([...owned]);
    throw e;
  }
  opts.onProgress?.(1);
  return { outputs: current, reports, ok: reports.every((r) => r.report.checks.every((c) => c.pass)) };
}
