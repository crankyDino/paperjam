// Rasterise (SPEC §6.4): pages become images. The output is not searchable.

import * as mupdf from "mupdf";
import type { RasteriseOptions } from "../../contracts.ts";
import { EngineError } from "../errors.ts";
import { openPdf, save, withDoc, withPage } from "../core.ts";
import { noTextCheck, pageCountCheck } from "../verify/common.ts";
import type { Op, OpContext } from "./types.ts";

export const DEFAULT_DPI = 150;

/** Build a new PDF where the selected pages are images of the originals. */
export function rasterisePages(src: mupdf.PDFDocument, opts: RasteriseOptions, ctx?: OpContext): Uint8Array {
  const dpi = opts.dpi ?? DEFAULT_DPI;
  if (!(dpi > 0 && dpi <= 1200)) throw new EngineError("E_BAD_OPTIONS", { op: "rasterise", msg: "dpi out of range" });
  const quality = Math.round((opts.jpegQuality ?? 0.85) * 100);
  const n = src.countPages();
  const only = opts.pages ? new Set(opts.pages) : null;
  const scale = dpi / 72;

  return withDoc(new mupdf.PDFDocument(), (out) => {
    for (let i = 0; i < n; i++) {
      if (only && !only.has(i)) {
        out.graftPage(-1, src, i);
        continue;
      }
      withPage(src, i, (page) => {
        const bounds = page.getBounds();
        const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
        const encoded = opts.format === "png" ? pix.asPNG() : pix.asJPEG(quality, false);
        pix.destroy();
        const w = bounds[2] - bounds[0];
        const h = bounds[3] - bounds[1];
        const image = new mupdf.Image(encoded);
        const imageRef = out.addImage(image);
        image.destroy();
        const resources = out.addObject({ XObject: { Im0: imageRef } });
        out.insertPage(-1, out.addPage([0, 0, w, h], 0, resources, `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`));
      });
      ctx?.progress((i + 1) / n);
    }
    return save(out);
  });
}

export const rasterise: Op<RasteriseOptions> = ([input], options, ctx) => {
  const { out, expected } = withDoc(openPdf(input!), (src) => ({
    out: rasterisePages(src, options, ctx),
    expected: src.countPages(),
  }));
  const checks = withDoc(openPdf(out), (doc) => {
    const c = [pageCountCheck(doc, expected)];
    if (!options.pages) c.push(noTextCheck(doc));
    return c;
  });
  return {
    outputs: [out],
    report: { checks, stats: { dpi: options.dpi ?? DEFAULT_DPI, out_kb: Math.round(out.length / 1024) }, warnings: [] },
  };
};
