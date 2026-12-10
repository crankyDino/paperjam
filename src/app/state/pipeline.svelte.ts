// The ops the user has chained, their settings, and the job that runs them.

import type { CompressOptions, DocId, OpName, Permission, RasteriseOptions, RedactOptions, Report, SplitOptions } from "../../contracts.ts";
import { planPipeline, type Plan } from "../../pipeline.ts";

export const OP_LABELS: Record<OpName, string> = {
  decrypt: "Remove password",
  merge: "Merge",
  split: "Split",
  redact: "Redact",
  rasterise: "Rasterise",
  compress: "Compress",
  encrypt: "Encrypt",
  crop: "Crop",
  scrub: "Scrub metadata",
};

export const pipeline = $state({ ops: ["redact"] as OpName[] });

function defaultSettings() {
  return {
    redact: { mode: "true" as RedactOptions["mode"], flattenDpi: 130 },
    rasterise: { dpi: 150, format: "jpeg", jpegQuality: 0.85 } as Required<Omit<RasteriseOptions, "pages">>,
    compress: { preset: "balanced" } as CompressOptions,
    split: { by: "ranges", ranges: "1-" } as SplitOptions,
    encrypt: { permissions: ["print"] as Permission[] },
  };
}

/** Per-op settings. Passwords are NOT here: they stay in their form fields
 *  until submit and are cleared right after (SPEC §6.3). */
export const settings = $state(defaultSettings());

/** "Reset all": back to a single Redact step with default settings. */
export function resetPipeline(): void {
  pipeline.ops = ["redact"];
  Object.assign(settings, defaultSettings());
}

export function plan(): Plan {
  return planPipeline(pipeline.ops.map((op) => ({ op, options: {} })));
}

export interface JobResult {
  outputs: DocId[];
  reports: { op: OpName; report: Report }[];
  ok: boolean;
  /** Suggested download name stem, from the input file name. */
  stem: string;
}

export const job = $state({
  running: false,
  progress: 0,
  op: null as OpName | null,
  result: null as JobResult | null,
  /** Set when the user confirmed downloading a file that failed checks. */
  overridden: false,
});
