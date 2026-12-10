// Export pages as image files (SPEC-IMAGES §5.6). Pixels only: no EXIF, no
// text, no PDF structure survives. Each file is re-read and checked before
// it is returned.

import * as mupdf from "mupdf";
import type { ExportImagesOptions, ExportedImage } from "../../contracts.ts";
import { openPdf, withPage } from "../core.ts";
import { EngineError } from "../errors.ts";
import { scanJpeg, sniffImage } from "../images.ts";

/** Encodes RGBA pixels as WebP. Only a browser can; see browser-codec.ts. */
export type WebpEncoder = (rgba: Uint8ClampedArray, width: number, height: number, quality: number) => Promise<Uint8Array>;

function pngSize(b: Uint8Array): [number, number] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return [v.getUint32(16), v.getUint32(20)];
}

/** Throws unless `bytes` is the format asked for, the size expected, and free of metadata. */
function checkFile(bytes: Uint8Array, ext: ExportedImage["ext"], w: number, h: number): void {
  const fail = (msg: string): never => {
    throw new EngineError("E_VERIFY_FAILED", { msg });
  };
  const kind = sniffImage(bytes);
  if (ext === "png") {
    if (kind !== "png") fail("export is not a PNG");
    const [pw, ph] = pngSize(bytes);
    if (pw !== w || ph !== h) fail("export size differs");
    // Walk the chunks: text and EXIF chunks carry metadata.
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let o = 8; o + 8 <= bytes.length; ) {
      const type = String.fromCharCode(...bytes.subarray(o + 4, o + 8));
      if (type === "eXIf" || type === "tEXt" || type === "iTXt" || type === "zTXt") fail("export carries PNG metadata");
      o += 12 + v.getUint32(o);
    }
  } else if (ext === "jpg") {
    if (kind !== "jpeg") fail("export is not a JPEG");
    const scan = scanJpeg(bytes);
    if (scan.width !== w || scan.height !== h) fail("export size differs");
    if (scan.clean.length !== bytes.length) fail("export carries JPEG metadata");
  } else if (kind !== "webp") fail("export is not a WebP");
}

export async function exportImages(bytes: Uint8Array, options: ExportImagesOptions, encodeWebp?: WebpEncoder): Promise<ExportedImage[]> {
  const quality = options.quality ?? 0.9;
  if (!(quality > 0 && quality <= 1)) throw new EngineError("E_BAD_OPTIONS", { msg: "quality out of range" });
  const baseScale = options.scale ?? 1;
  if (!(baseScale > 0 && baseScale <= 16)) throw new EngineError("E_BAD_OPTIONS", { msg: "scale out of range" });
  if (options.maxSide !== undefined && !(Number.isInteger(options.maxSide) && options.maxSide >= 1)) {
    throw new EngineError("E_BAD_OPTIONS", { msg: "maxSide out of range" });
  }
  if (options.format === "webp" && !encodeWebp) throw new EngineError("E_UNSUPPORTED_FORMAT", { msg: "WebP export needs a browser" });

  const results: ExportedImage[] = [];
  const doc = openPdf(bytes);
  try {
    const wanted = options.pages ?? Array.from({ length: doc.countPages() }, (_, i) => i);
    for (const i of wanted) {
      if (!Number.isInteger(i) || i < 0 || i >= doc.countPages()) throw new EngineError("E_BAD_OPTIONS", { msg: "page out of range" });
      const one = await withPage(doc, i, async (page) => {
        const b = page.getBounds();
        let scale = baseScale;
        if (options.maxSide) scale = Math.min(scale, options.maxSide / Math.max(b[2] - b[0], b[3] - b[1]));
        const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
        try {
          const width = pix.getWidth();
          const height = pix.getHeight();
          if (options.format === "png") return { bytes: pix.asPNG(), ext: "png" as const, width, height };
          if (options.format === "jpeg") return { bytes: pix.asJPEG(Math.round(quality * 100), false), ext: "jpg" as const, width, height };
          const rgba = new Uint8ClampedArray(width * height * 4);
          const src = pix.getPixels();
          const stride = pix.getStride();
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
              const s = y * stride + x * 3;
              const d = (y * width + x) * 4;
              rgba[d] = src[s]!;
              rgba[d + 1] = src[s + 1]!;
              rgba[d + 2] = src[s + 2]!;
              rgba[d + 3] = 255;
            }
          }
          return { bytes: await encodeWebp!(rgba, width, height, quality), ext: "webp" as const, width, height };
        } finally {
          pix.destroy();
        }
      });
      checkFile(one.bytes, one.ext, one.width, one.height);
      results.push({ page: i, ...one });
    }
  } finally {
    doc.destroy();
  }
  return results;
}
