// Merge / split (SPEC §6.5): page-level copies into new documents.

import * as mupdf from "mupdf";
import type { Check, ImageLayoutOptions, MergeOptions, PageRef, SplitOptions } from "../../contracts.ts";
import { parseRanges } from "../../ranges.ts";
import { openPdf, pageTexts, save, withDoc, withPage } from "../core.ts";
import { EngineError } from "../errors.ts";
import { addImagePage, prepareNative, sniffImage, type PreparedImage } from "../images.ts";
import type { Op, OpContext } from "./types.ts";

interface Source {
  doc: mupdf.PDFDocument;
  texts: string[];
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Copy `refs` (in order) from `sources` into a new document. */
function assemble(sources: Source[], refs: PageRef[]): Uint8Array {
  return withDoc(new mupdf.PDFDocument(), (out) => {
    refs.forEach((ref, i) => {
      out.graftPage(-1, sources[ref.input]!.doc, ref.page);
      if (ref.rotate) {
        const pageObj = out.findPage(i);
        const current = pageObj.get("Rotate");
        const base = current.isNull() ? 0 : current.asNumber();
        pageObj.put("Rotate", (((base + ref.rotate) % 360) + 360) % 360);
      }
    });
    return save(out, "garbage=deduplicate,compress");
  });
}

/** Output page i must carry the same text as the source page it came from. */
function textCheck(outputs: Uint8Array[], refsPerOutput: PageRef[][], sources: Source[]): Check {
  const mismatched: string[] = [];
  outputs.forEach((bytes, o) => {
    const texts = withDoc(openPdf(bytes), pageTexts);
    refsPerOutput[o]!.forEach((ref, i) => {
      if (norm(texts[i] ?? "") !== norm(sources[ref.input]!.texts[ref.page]!)) {
        mismatched.push(outputs.length > 1 ? `file ${o + 1} page ${i + 1}` : `page ${i + 1}`);
      }
    });
  });
  return {
    id: "page-text",
    label: "Every page has the text of its source page",
    pass: mismatched.length === 0,
    detail: mismatched.length ? "Different: " + mismatched.join(", ") : "All pages match",
  };
}

function totalCheck(outputs: Uint8Array[], expected: number): Check {
  const counts = outputs.map((b) => withDoc(openPdf(b), (d) => d.countPages()));
  const total = counts.reduce((a, b) => a + b, 0);
  return {
    id: "page-total",
    label: "Page count",
    pass: total === expected,
    detail: outputs.length > 1 ? `${total} pages in ${outputs.length} files (expected ${expected})` : `${total} of ${expected} pages`,
  };
}

function withSources<T>(inputs: Uint8Array[], fn: (sources: Source[]) => T): T {
  const sources: Source[] = [];
  try {
    for (const bytes of inputs) {
      const doc = openPdf(bytes);
      sources.push({ doc, texts: pageTexts(doc) });
    }
    return fn(sources);
  } finally {
    for (const s of sources) s.doc.destroy();
  }
}

function build(sources: Source[], groups: PageRef[][], ctx: OpContext) {
  const outputs = groups.map((g, i) => {
    const out = assemble(sources, g);
    ctx.progress(((i + 1) / groups.length) * 0.8);
    return out;
  });
  const expected = groups.reduce((n, g) => n + g.length, 0);
  const checks = [totalCheck(outputs, expected), textCheck(outputs, groups, sources)];
  ctx.progress(1);
  return { outputs, report: { checks, warnings: [], stats: { pages: expected, files: outputs.length } } };
}

/** The image behind page `ref`: the original it was loaded from, or the page as drawn. */
function imageFor(source: Source, ref: PageRef, original: Uint8Array | undefined, layout: ImageLayoutOptions): PreparedImage {
  const fmt = original ? sniffImage(original) : null;
  if (original && source.texts.length === 1 && (fmt === "jpeg" || fmt === "png" || fmt === "gif" || fmt === "bmp")) return prepareNative(original, layout);
  const png = withPage(source.doc, ref.page, (page) => {
    const pix = page.toPixmap(mupdf.Matrix.scale(1, 1), mupdf.ColorSpace.DeviceRGB, false, true);
    try {
      return pix.asPNG();
    } finally {
      pix.destroy();
    }
  });
  return prepareNative(png, layout);
}

/** Merge to PDF with a page size: every page is laid out again from its image. */
function laidOut(sources: Source[], refs: PageRef[], layout: ImageLayoutOptions, originals: (Uint8Array | undefined)[], ctx: OpContext) {
  const out = new mupdf.PDFDocument();
  try {
    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i]!;
      const img = imageFor(sources[ref.input]!, ref, originals[ref.input], layout);
      try {
        addImagePage(out, img, layout);
      } finally {
        img.image.destroy();
      }
      if (ref.rotate) {
        const pageObj = out.findPage(i);
        pageObj.put("Rotate", ((ref.rotate % 360) + 360) % 360);
      }
      ctx.progress(((i + 1) / refs.length) * 0.8);
    }
    const bytes = save(out, "garbage=deduplicate,compress");
    const pages = withDoc(openPdf(bytes), (d) => d.countPages());
    const checks: Check[] = [{ id: "page-total", label: "Page count", pass: pages === refs.length, detail: `${pages} of ${refs.length} pages` }];
    ctx.progress(1);
    return { outputs: [bytes], report: { checks, warnings: [], stats: { pages: refs.length, files: 1 } } };
  } finally {
    out.destroy();
  }
}

function checkRefs(sources: Source[], refs: PageRef[]): void {
  if (refs.length === 0) throw new EngineError("E_NO_SELECTION", { op: "merge" });
  for (const r of refs) {
    const src = sources[r.input];
    if (!src || !Number.isInteger(r.page) || r.page < 0 || r.page >= src.texts.length) {
      throw new EngineError("E_BAD_OPTIONS", { op: "merge", msg: "page reference out of range" });
    }
    if (r.rotate !== undefined && ![0, 90, 180, 270].includes(r.rotate)) {
      throw new EngineError("E_BAD_OPTIONS", { op: "merge", msg: "rotation must be a multiple of 90" });
    }
  }
}

export const merge: Op<MergeOptions> = (inputs, options, ctx) =>
  withSources(inputs, (sources) => {
    const refs: PageRef[] = options.pages ?? sources.flatMap((s, input) => s.texts.map((_, page) => ({ input, page })));
    checkRefs(sources, refs);
    if (options.layout && options.layout.pageSize && options.layout.pageSize !== "fit") {
      return laidOut(sources, refs, options.layout, ctx.originals ?? [], ctx);
    }
    return build(sources, [refs], ctx);
  });

export function splitGroups(options: SplitOptions, pageCount: number): number[][] {
  const all = Array.from({ length: pageCount }, (_, i) => i);
  switch (options.by) {
    case "ranges":
      return parseRanges(options.ranges, pageCount);
    case "every": {
      if (!Number.isInteger(options.n) || options.n < 1) {
        throw new EngineError("E_BAD_OPTIONS", { op: "split", msg: "n must be a positive integer" });
      }
      const groups: number[][] = [];
      for (let i = 0; i < pageCount; i += options.n) groups.push(all.slice(i, i + options.n));
      return groups;
    }
    case "page":
      return all.map((i) => [i]);
    default:
      throw new EngineError("E_BAD_OPTIONS", { op: "split", msg: "unknown split mode" });
  }
}

export const split: Op<SplitOptions> = ([input], options, ctx) =>
  withSources([input!], (sources) => {
    const groups = splitGroups(options, sources[0]!.texts.length);
    return build(sources, groups.map((g) => g.map((page) => ({ input: 0, page }))), ctx);
  });
