// Redact (SPEC §6.1): permanently remove everything under the boxes (text
// glyphs, image pixels, covered vector art), strip hidden document data,
// then verify the output from scratch.

import * as mupdf from "mupdf";
import type { Rect, RedactOptions } from "../../contracts.ts";
import { openPdf, sanitize, save, textInside, withDoc, withPage } from "../core.ts";
import { verifyRedaction } from "../verify/redaction.ts";
import { rasterisePages } from "./rasterise.ts";
import type { Op } from "./types.ts";

export function boxMap(boxes: Record<number, Rect[]>): Map<number, Rect[]> {
  return new Map(Object.entries(boxes).map(([k, v]) => [Number(k), v] as [number, Rect[]]).filter(([, v]) => v.length));
}

function applyBoxes(doc: mupdf.PDFDocument, pageIndex: number, rects: Rect[]): void {
  withPage(doc, pageIndex, (page) => {
    for (const r of rects) page.createAnnotation("Redact").setRect(r);
    page.applyRedactions(
      true,
      mupdf.PDFPage.REDACT_IMAGE_PIXELS,
      mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED,
      mupdf.PDFPage.REDACT_TEXT_REMOVE,
    );
  });
}

export const redact: Op<RedactOptions> = ([input], options, ctx) => {
  const boxes = boxMap(options.boxes);
  const redactedStrings: string[] = [];

  const { out, pageCount } = withDoc(openPdf(input!), (doc) => {
    // Turn annotations and form fields into ordinary page content, so what
    // you see is exactly what gets redacted, and comment/field text that
    // isn't visible doesn't survive in annotation objects.
    doc.bake(true, true);
    const pageCount = doc.countPages();
    let done = 0;
    for (const [i, rects] of boxes) {
      if (i < 0 || i >= pageCount) continue;
      redactedStrings.push(...withPage(doc, i, (p) => textInside(p, rects)));
      applyBoxes(doc, i, rects);
      ctx.progress((++done / Math.max(boxes.size, 1)) * 0.5);
    }
    // Save and re-open, so sanitising works on a clean object graph.
    const redacted = save(doc, "encrypt=none");
    const out = withDoc(new mupdf.PDFDocument(redacted), (copy) => {
      sanitize(copy);
      return options.mode === "flatten" ? rasterisePages(copy, options.flatten ?? {}) : save(copy);
    });
    return { out, pageCount };
  });
  ctx.progress(0.8);

  const { checks, warnings } = verifyRedaction({
    output: out,
    mode: options.mode,
    boxes,
    redactedStrings,
    expectedPageCount: pageCount,
  });
  ctx.progress(1);
  let boxCount = 0;
  for (const r of boxes.values()) boxCount += r.length;
  return { outputs: [out], report: { checks, warnings, stats: { boxes: boxCount, pages: pageCount } } };
};
