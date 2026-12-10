// Compress (SPEC §6.2). Lossless: rewrite with garbage collection and stream,
// font and image compression. Balanced/small: also downsample images whose
// effective resolution is over the limit.
//
// MuPDF.js has no image-rewrite API (pre-build check C1), so downsampling is
// done here with MuPDF primitives: a capture device finds how large each
// image is drawn, a draw device resamples it, and the image stream is
// replaced in place with a JPEG. Works the same in the worker and in Node.

import * as mupdf from "mupdf";
import type { Check, CompressOptions, ReportWarning } from "../../contracts.ts";
import { kb, openPdf, pageTexts, save, withDoc } from "../core.ts";
import { EngineError } from "../errors.ts";
import { pageCountCheck } from "../verify/common.ts";
import type { Op } from "./types.ts";

const PRESETS = {
  lossless: null,
  balanced: { maxImageDpi: 150, jpegQuality: 0.8 },
  small: { maxImageDpi: 96, jpegQuality: 0.6 },
} as const;

const LOSSLESS_SAVE = "garbage=deduplicate,compress,compress-fonts,compress-images,clean";

/** Smallest size (points) each image is drawn at, keyed by "w x h" pixels. */
function smallestPlacements(doc: mupdf.PDFDocument): Map<string, { w: number; h: number }> {
  const sizes = new Map<string, { w: number; h: number }>();
  const device = new mupdf.Device({
    fillImage(image: mupdf.Image, ctm: mupdf.Matrix) {
      const key = `${image.getWidth()}x${image.getHeight()}`;
      const w = Math.hypot(ctm[0], ctm[1]);
      const h = Math.hypot(ctm[2], ctm[3]);
      const prev = sizes.get(key);
      sizes.set(key, prev ? { w: Math.min(prev.w, w), h: Math.min(prev.h, h) } : { w, h });
    },
  });
  try {
    for (let i = 0; i < doc.countPages(); i++) {
      const page = doc.loadPage(i);
      page.run(device, mupdf.Matrix.identity);
      page.destroy();
    }
    device.close();
  } finally {
    device.destroy();
  }
  return sizes;
}

interface DownsampleResult {
  replaced: number;
  skippedTransparent: number;
}

interface DownsampleLimits {
  /** Pixels per inch of the drawn size. */
  maxDpi?: number;
  /** Longest side in pixels, whatever the drawn size. Also re-encodes images that already fit. */
  maxSide?: number;
  quality: number;
}

/** Shrink a soft mask to `nw` x `nh` as a flat 8-bit gray stream. */
function resampleMask(doc: mupdf.PDFDocument, mask: mupdf.PDFObject, nw: number, nh: number): void {
  const image = doc.loadImage(mask);
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, nw, nh], false);
  pix.clear(0);
  const draw = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
  draw.fillImage(image, [nw, 0, 0, nh, 0, 0], 1);
  draw.close();
  draw.destroy();
  image.destroy();
  // Rows are `nw` bytes wide for 8-bit gray.
  mask.writeStream(new Uint8Array(pix.getPixels()));
  pix.destroy();
  mask.put("Width", nw);
  mask.put("Height", nh);
  mask.put("BitsPerComponent", 8);
  mask.put("ColorSpace", doc.newName("DeviceGray"));
  mask.delete("Filter");
  mask.delete("DecodeParms");
  mask.delete("Decode");
}

function downsampleImages(doc: mupdf.PDFDocument, limits: DownsampleLimits): DownsampleResult {
  const { maxDpi, maxSide, quality } = limits;
  const placements = smallestPlacements(doc);
  const result: DownsampleResult = { replaced: 0, skippedTransparent: 0 };

  // Images used as another image's mask are handled with their parent.
  const maskTargets = new Set<number>();
  const n = doc.countObjects();
  const images: number[] = [];
  // Stream-ness belongs to the indirect reference: resolving loses it.
  for (let num = 1; num < n; num++) {
    const ref = doc.newIndirect(num);
    if (!ref.isStream() || ref.get("Subtype").asName() !== "Image") continue;
    images.push(num);
    for (const k of ["SMask", "Mask"]) {
      const m = ref.get(k);
      if (m.isIndirect()) maskTargets.add(m.asIndirect());
    }
  }

  for (const num of images) {
    if (maskTargets.has(num)) continue;
    const ref = doc.newIndirect(num);
    if (ref.get("ImageMask").isBoolean() && ref.get("ImageMask").asBoolean()) continue;
    const w = ref.get("Width").asNumber();
    const h = ref.get("Height").asNumber();
    const bpc = ref.get("BitsPerComponent").isNull() ? 8 : ref.get("BitsPerComponent").asNumber();
    if (bpc < 8) continue; // bilevel scans: JPEG would make them worse
    const placed = placements.get(`${w}x${h}`);
    let f = 1;
    if (maxDpi !== undefined && placed && placed.w > 0 && placed.h > 0) {
      const dpi = Math.max(w / (placed.w / 72), h / (placed.h / 72));
      if (dpi > maxDpi) f = maxDpi / dpi;
    }
    if (maxSide !== undefined) f = Math.min(f, maxSide / Math.max(w, h));
    // Without a side limit only over-resolution images are touched.
    if (f >= 1 && maxSide === undefined) continue;
    if (maxSide === undefined && !placed) continue;
    f = Math.min(f, 1);
    if (!ref.get("Mask").isNull()) {
      result.skippedTransparent++;
      continue;
    }
    const smask = ref.get("SMask");
    if (!smask.isNull() && !smask.isIndirect()) {
      result.skippedTransparent++;
      continue;
    }

    const nw = Math.max(1, Math.floor(w * f));
    const nh = Math.max(1, Math.floor(h * f));
    const image = doc.loadImage(ref);
    const gray = image.getNumberOfComponents() === 1;
    const cs = gray ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
    const pix = new mupdf.Pixmap(cs, [0, 0, nw, nh], false);
    pix.clear(255);
    const draw = new mupdf.DrawDevice(mupdf.Matrix.identity, pix);
    // MuPDF image space: unit square, first row at y = 0 (pixmap top).
    draw.fillImage(image, [nw, 0, 0, nh, 0, 0], 1);
    draw.close();
    draw.destroy();
    image.destroy();
    const jpeg = pix.asJPEG(Math.round(quality * 100), false);
    pix.destroy();
    if (jpeg.length >= ref.readRawStream().getLength() && f === 1) continue; // no gain
    if (!smask.isNull()) resampleMask(doc, smask, nw, nh);

    ref.writeRawStream(jpeg);
    ref.put("Width", nw);
    ref.put("Height", nh);
    ref.put("BitsPerComponent", 8);
    ref.put("ColorSpace", doc.newName(gray ? "DeviceGray" : "DeviceRGB"));
    ref.put("Filter", doc.newName("DCTDecode"));
    ref.delete("DecodeParms");
    ref.delete("Decode");
    result.replaced++;
  }
  return result;
}

export const compress: Op<CompressOptions> = ([input], options, ctx) => {
  const preset = PRESETS[options.preset];
  if (preset === undefined) throw new EngineError("E_BAD_OPTIONS", { op: "compress", msg: "unknown preset" });
  const maxDpi = options.maxImageDpi ?? preset?.maxImageDpi;
  const quality = options.jpegQuality ?? preset?.jpegQuality ?? 0.8;
  const maxSide = options.maxImageSide;
  if (maxSide !== undefined && !(Number.isInteger(maxSide) && maxSide >= 16 && maxSide <= 100_000)) {
    throw new EngineError("E_BAD_OPTIONS", { op: "compress", msg: "maxImageSide out of range" });
  }
  if (maxDpi !== undefined && !(maxDpi > 0 && maxDpi <= 2400)) {
    throw new EngineError("E_BAD_OPTIONS", { op: "compress", msg: "maxImageDpi out of range" });
  }
  if (!(quality > 0 && quality <= 1)) throw new EngineError("E_BAD_OPTIONS", { op: "compress", msg: "jpegQuality out of range" });

  const warnings: ReportWarning[] = [];
  const { out, texts, ds } = withDoc(openPdf(input!), (doc) => {
    const texts = pageTexts(doc);
    ctx.progress(0.2);
    const ds =
      (preset && maxDpi !== undefined) || maxSide !== undefined
        ? downsampleImages(doc, { maxDpi: preset ? maxDpi : undefined, maxSide, quality })
        : null;
    ctx.progress(0.7);
    return { out: save(doc, LOSSLESS_SAVE), texts, ds };
  });
  if (ds?.skippedTransparent) {
    warnings.push({
      code: "E_DOWNSAMPLE_UNSUPPORTED",
      detail: `${ds.skippedTransparent} image(s) with transparency were kept at full resolution.`,
    });
  }

  const norm = (s: string) => s.replace(/\s+/g, " ").trim();
  const checks = withDoc(openPdf(out), (doc): Check[] => {
    const after = pageTexts(doc);
    const differ = texts.flatMap((t, i) => (norm(t) === norm(after[i] ?? "") ? [] : [i + 1]));
    return [
      pageCountCheck(doc, texts.length),
      {
        id: "page-text",
        label: "Text is unchanged on every page",
        pass: differ.length === 0,
        detail: differ.length ? `Different on page(s) ${differ.join(", ")}` : "All pages match",
      },
    ];
  });
  ctx.progress(1);

  return {
    outputs: [out],
    report: {
      checks,
      warnings,
      stats: {
        preset: options.preset,
        in_kb: kb(input!.length),
        out_kb: kb(out.length),
        ...(ds ? { images_downsampled: ds.replaced } : {}),
        ...(maxDpi !== undefined && preset ? { dpi: maxDpi } : {}),
        ...(maxSide !== undefined ? { max_side_px: maxSide } : {}),
      },
    },
  };
};
