// Crop (SPEC-IMAGES §4). "true" deletes what is outside the box; "hide"
// only sets the CropBox, which leaves the content in the file.
//
// Pages with no text are rebuilt from the cropped region, so the pixels
// outside it are gone from the file. Pages with text keep their content, with
// everything outside the box removed by redaction, then get a smaller page box.

import * as mupdf from "mupdf";
import type { Check, CropOptions, Rect, ReportWarning } from "../../contracts.ts";
import { charCounts, pageCountCheck } from "../verify/common.ts";
import { openPdf, pageTexts, save, textInside, withDoc, withPage } from "../core.ts";
import { EngineError } from "../errors.ts";
import type { Op } from "./types.ts";

const MIN_SIDE = 1;
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** How many pixels per point the page's images carry (the finest one). */
function imageScale(page: mupdf.PDFPage): number {
  let best = 0;
  const device = new mupdf.Device({
    fillImage(image: mupdf.Image, ctm: mupdf.Matrix) {
      const placed = Math.hypot(ctm[0], ctm[1]);
      if (placed > 0) best = Math.max(best, image.getWidth() / placed);
    },
  });
  try {
    page.run(device, mupdf.Matrix.identity);
    device.close();
  } finally {
    device.destroy();
  }
  return best > 0 ? best : 2;
}

function clampBox(box: Rect, bounds: Rect): Rect {
  return [Math.max(box[0], bounds[0]), Math.max(box[1], bounds[1]), Math.min(box[2], bounds[2]), Math.min(box[3], bounds[3])];
}

function validBox(b: unknown): b is Rect {
  return Array.isArray(b) && b.length === 4 && b.every((n) => Number.isFinite(n));
}

/** Rebuild one page from the pixels inside `box` (page space). */
function rasterCrop(out: mupdf.PDFDocument, page: mupdf.PDFPage, box: Rect): number {
  const s = imageScale(page);
  const px0 = Math.round(box[0] * s);
  const py0 = Math.round(box[1] * s);
  const w = Math.max(1, Math.round(box[2] * s) - px0);
  const h = Math.max(1, Math.round(box[3] * s) - py0);
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
  try {
    pix.clear(255);
    const m = mupdf.Matrix.concat(mupdf.Matrix.scale(s, s), mupdf.Matrix.translate(-px0, -py0));
    const dev = new mupdf.DrawDevice(m, pix);
    try {
      page.run(dev, mupdf.Matrix.identity);
      dev.close();
    } finally {
      dev.destroy();
    }
    const png = pix.asPNG();
    const image = new mupdf.Image(png);
    const ref = out.addImage(image);
    image.destroy();
    const pw = w / s;
    const ph = h / s;
    const resources = out.addObject({ XObject: { Im0: ref } });
    out.insertPage(-1, out.addPage([0, 0, pw, ph], 0, resources, `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`));
    return s;
  } finally {
    pix.destroy();
  }
}

/** The four strips of the page outside `box`, in page space. */
function outsideStrips(bounds: Rect, box: Rect): Rect[] {
  const [bx0, by0, bx1, by1] = bounds;
  return [
    [bx0, by0, bx1, box[1]],
    [bx0, box[3], bx1, by1],
    [bx0, box[1], box[0], box[3]],
    [box[2], box[1], bx1, box[3]],
  ].filter((r) => r[2]! - r[0]! > 0 && r[3]! - r[1]! > 0) as Rect[];
}

/** Page-space rect to the page's own (unrotated) user space. */
function toUserSpace(page: mupdf.PDFPage, r: Rect): Rect {
  return mupdf.Rect.transform(r, mupdf.Matrix.invert(page.getTransform()));
}

function setBoxes(doc: mupdf.PDFDocument, pageIndex: number, user: Rect, both: boolean): void {
  const pageObj = doc.findPage(pageIndex);
  if (both) pageObj.put("MediaBox", user);
  pageObj.put("CropBox", user);
}

export const crop: Op<CropOptions> = ([input], options, ctx) => {
  const mode = options.mode ?? "true";
  if (mode !== "true" && mode !== "hide") throw new EngineError("E_BAD_OPTIONS", { op: "crop", msg: "unknown crop mode" });
  const entries = Object.entries(options.boxes ?? {}).map(([k, v]) => [Number(k), v] as const);
  if (entries.length === 0) throw new EngineError("E_NO_SELECTION", { op: "crop" });
  for (const [k, v] of entries) {
    if (!Number.isInteger(k) || !validBox(v) || v[2] - v[0] < MIN_SIDE || v[3] - v[1] < MIN_SIDE) {
      throw new EngineError("E_BAD_OPTIONS", { op: "crop", msg: "crop box is empty or invalid" });
    }
  }
  const boxes = new Map<number, Rect>(entries);

  const warnings: ReportWarning[] = [];
  const expectedText = new Map<number, string>();
  const expectedSize = new Map<number, [number, number]>();
  let pages = 0;

  const out = withDoc(openPdf(input!), (src) => {
    pages = src.countPages();
    const chars = charCounts(src);
    for (const i of boxes.keys()) {
      if (i < 0 || i >= pages) throw new EngineError("E_BAD_OPTIONS", { op: "crop", msg: "crop page out of range" });
    }
    const dst = new mupdf.PDFDocument();
    try {
      for (let i = 0; i < pages; i++) {
        const given = boxes.get(i);
        if (!given) {
          dst.graftPage(-1, src, i);
          continue;
        }
        const index = dst.countPages();
        withPage(src, i, (page) => {
          const bounds = page.getBounds() as Rect;
          const box = clampBox(given, bounds);
          if (box[2] - box[0] < MIN_SIDE || box[3] - box[1] < MIN_SIDE) {
            throw new EngineError("E_BAD_OPTIONS", { op: "crop", msg: "crop box is outside the page" });
          }
          expectedSize.set(i, [box[2] - box[0], box[3] - box[1]]);
          expectedText.set(i, norm(textInside(page, [box]).join(" ")));
          const hasText = chars[i]! > 0;
          if (mode === "hide") {
            dst.graftPage(-1, src, i);
            setBoxes(dst, index, toUserSpace(page, box), false);
            return;
          }
          if (!hasText) {
            rasterCrop(dst, page, box);
            return;
          }
          // Text page: delete everything outside the box, then shrink the page.
          for (const r of outsideStrips(bounds, box)) page.createAnnotation("Redact").setRect(r);
          page.applyRedactions(
            false,
            mupdf.PDFPage.REDACT_IMAGE_PIXELS,
            mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_TOUCHED,
            mupdf.PDFPage.REDACT_TEXT_REMOVE,
          );
          const user = toUserSpace(page, box);
          dst.graftPage(-1, src, i);
          setBoxes(dst, index, user, true);
        });
        ctx.progress(((i + 1) / pages) * 0.7);
      }
      return save(dst, "garbage=deduplicate,compress,clean");
    } finally {
      dst.destroy();
    }
  });

  if (mode === "hide") warnings.push({ code: "E_CROP_HIDES_ONLY", detail: "Content outside the box is still in the file." });

  const checks = withDoc(openPdf(out), (doc): Check[] => {
    const c: Check[] = [pageCountCheck(doc, pages)];
    const wrongSize: number[] = [];
    const leaked: number[] = [];
    const texts = pageTexts(doc);
    for (const [i, [w, h]] of expectedSize) {
      withPage(doc, i, (page) => {
        const b = page.getBounds();
        // Raster crops snap to whole pixels, so allow a little slack.
        const tol = 1.5;
        if (Math.abs(b[2] - b[0] - w) > tol || Math.abs(b[3] - b[1] - h) > tol) wrongSize.push(i + 1);
      });
      if (mode === "true" && norm(texts[i] ?? "") !== expectedText.get(i)) leaked.push(i + 1);
    }
    c.push({
      id: "crop-bounds",
      label: "Cropped pages match the box",
      pass: wrongSize.length === 0,
      detail: wrongSize.length ? `Wrong size on page(s) ${wrongSize.join(", ")}` : `${expectedSize.size} page(s) cropped`,
    });
    if (mode === "true") {
      c.push({
        id: "crop-text",
        label: "Only text inside the box is left",
        pass: leaked.length === 0,
        detail: leaked.length ? `Text differs on page(s) ${leaked.join(", ")}` : "No text from outside the box",
      });
    }
    return c;
  });
  ctx.progress(1);

  return { outputs: [out], report: { checks, warnings, stats: { pages_cropped: boxes.size, mode } } };
};
