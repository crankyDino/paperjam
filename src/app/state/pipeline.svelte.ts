// The ops the user has chained, their settings, and the job that runs them.

import type { CompressOptions, CropOptions, DocId, ExportImagesOptions, ImageLayoutOptions, OpName, Permission, RasteriseOptions, RedactOptions, Report, SplitOptions } from "../../contracts.ts";
import { planPipeline, type Plan } from "../../pipeline.ts";
import { docs, ui } from "./docs.svelte.ts";
import { app, type Mode } from "./mode.svelte.ts";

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

/** What each mode offers, in the order shown. */
export const MODE_OPS: Record<Mode, OpName[]> = {
  pdf: ["redact", "merge", "split", "compress", "encrypt", "decrypt", "rasterise"],
  image: ["crop", "redact", "merge", "compress", "scrub"],
};

/** The ops selected when a mode is first shown, or reset. */
const DEFAULT_OPS: Record<Mode, OpName[]> = { pdf: ["redact"], image: ["crop"] };

/** "Merge" is "Merge to PDF" in Image mode: its output is a PDF, not images. */
export const opLabel = (op: OpName, mode: Mode = app.mode): string => (mode === "image" && op === "merge" ? "Merge to PDF" : OP_LABELS[op]);

/** The ops of the mode on screen. The other mode's selection is kept aside. */
export const pipeline = $state({ ops: [...DEFAULT_OPS.pdf] as OpName[] });
const aside: Record<Mode, OpName[]> = { pdf: [], image: [...DEFAULT_OPS.image] };

function defaultSettings() {
  return {
    redact: { mode: "true" as RedactOptions["mode"], flattenDpi: 130 },
    rasterise: { dpi: 150, format: "jpeg", jpegQuality: 0.85 } as Required<Omit<RasteriseOptions, "pages">>,
    compress: { preset: "balanced" } as CompressOptions,
    split: { by: "ranges", ranges: "1-" } as SplitOptions,
    encrypt: { permissions: ["print"] as Permission[] },
    // Image mode
    crop: { mode: "true" as NonNullable<CropOptions["mode"]> },
    imageRedact: { mode: "flatten" as RedactOptions["mode"] },
    imageMerge: { pageSize: "fit", margin: 36, fit: "contain" } as Required<Omit<ImageLayoutOptions, "keepMetadata">>,
    imageCompress: { quality: 0.8, maxSide: 0 },
    imageExport: { format: "png", quality: 0.9 } as Required<Pick<ExportImagesOptions, "format" | "quality">>,
    imageOpen: { keepMetadata: false },
  };
}

/** Per-op settings. Passwords are NOT here: they stay in their form fields
 *  until submit and are cleared right after (SPEC §6.3). */
export const settings = $state(defaultSettings());

/** "Reset all": the mode on screen goes back to its first step and default
 *  settings. The other mode is left alone. */
export function resetPipeline(): void {
  pipeline.ops = [...DEFAULT_OPS[app.mode]];
  const fresh = defaultSettings();
  const own = app.mode === "pdf" ? (["redact", "rasterise", "compress", "split", "encrypt"] as const) : (["crop", "imageRedact", "imageMerge", "imageCompress", "imageExport", "imageOpen"] as const);
  for (const k of own) (settings as Record<string, unknown>)[k] = fresh[k];
}

/** Show `next`: keep this mode's selection aside and bring the other back. */
export function setMode(next: Mode): void {
  if (next === app.mode) return;
  aside[app.mode] = [...pipeline.ops];
  app.mode = next;
  pipeline.ops = [...aside[next]];
  if (!docs.some((d) => d.id === ui.activeId && d.mode === next)) ui.activeId = docs.find((d) => d.mode === next)?.id ?? null;
}

export function plan(): Plan {
  return planPipeline(pipeline.ops.map((op) => ({ op, options: {} })));
}

export interface JobResult {
  /** "pdf": the outputs are PDFs. "images": each output is exported as image
   *  files (Image mode without merge, or PDF mode with Rasterise). */
  kind: "pdf" | "images";
  /** Format and quality (and, for PDF-mode Rasterise, scale) the image files
   *  are exported with, fixed when the job ran. */
  images?: Required<Pick<ExportImagesOptions, "format" | "quality">> & Pick<ExportImagesOptions, "scale">;
  /** Input file name stem of each output, for naming exported images. */
  stems: string[];
  /** Image mode image files only: the open image each output came from, so
   *  the download can skip images whose `includeInDownload` tick is off. */
  sources?: DocId[];
  /** Name suffix of the ops that ran, e.g. "cropped-compressed". */
  suffix: string;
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
