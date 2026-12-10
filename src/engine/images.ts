// Images to PDF (SPEC-IMAGES §2, §3). Every image loaded in Image mode is
// converted here to a one-page PDF, so every other op sees an ordinary PDF.
//
// MuPDF ignores EXIF orientation and copies a JPEG's bytes into the PDF
// untouched, EXIF and GPS included. So this module reads the orientation
// itself, applies it with the page's content matrix, and strips the
// metadata segments from the JPEG stream.

import * as mupdf from "mupdf";
import type { ImageLayoutOptions } from "../contracts.ts";
import { EngineError } from "./errors.ts";
import { save, withDoc } from "./core.ts";

/** Longest allowed image, in pixels (width x height). */
export const MAX_IMAGE_PIXELS = 100_000_000;

export type ImageFormat = "jpeg" | "png" | "gif" | "bmp" | "webp" | "avif";

/** Formats MuPDF decodes itself. The others need the browser's decoder. */
const NATIVE: readonly ImageFormat[] = ["jpeg", "png", "gif", "bmp"];

/** Decoded pixels from a browser decoder (WebP, AVIF). Non-premultiplied RGBA. */
export interface DecodedImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}
export type ImageDecoder = (bytes: Uint8Array) => Promise<DecodedImage>;

/** The image format from its magic bytes, never from a file name. */
export function sniffImage(b: Uint8Array): ImageFormat | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 4) === "PNG") return "png";
  if (b.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "gif";
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d) return "bmp";
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "webp";
  if (b.length >= 12 && ascii(4, 8) === "ftyp" && /^(avif|avis)$/.test(ascii(8, 12))) return "avif";
  return null;
}

// ---------------------------------------------------------------------------
// JPEG: orientation and metadata
// ---------------------------------------------------------------------------

/** Segments worth keeping: JFIF (E0), ICC profile (E2), Adobe colour transform (EE). */
const KEEP_APP = new Set([0xe0, 0xe2, 0xee]);

interface JpegScan {
  /** EXIF orientation 1..8 (1 when absent or invalid). */
  orientation: number;
  /** The file without EXIF, XMP, IPTC, thumbnails and comments. */
  clean: Uint8Array;
  width: number;
  height: number;
}

function exifOrientation(seg: Uint8Array): number {
  // seg starts after the marker's length field: "Exif\0\0" + TIFF block.
  if (seg.length < 14 || String.fromCharCode(...seg.subarray(0, 4)) !== "Exif") return 1;
  const t = seg.subarray(6);
  const le = t[0] === 0x49 && t[1] === 0x49;
  if (!le && !(t[0] === 0x4d && t[1] === 0x4d)) return 1;
  const v = new DataView(t.buffer, t.byteOffset, t.byteLength);
  const u16 = (o: number) => v.getUint16(o, le);
  const u32 = (o: number) => v.getUint32(o, le);
  if (t.length < 8 || u16(2) !== 0x2a) return 1;
  const ifd = u32(4);
  if (ifd + 2 > t.length) return 1;
  const n = u16(ifd);
  for (let i = 0; i < n; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > t.length) return 1;
    if (u16(e) === 0x0112) {
      const o = u16(e + 8);
      return o >= 1 && o <= 8 ? o : 1;
    }
  }
  return 1;
}

/** Read orientation and size, and drop every metadata segment. Throws
 *  E_IMAGE_DECODE if the structure is broken. */
export function scanJpeg(b: Uint8Array): JpegScan {
  const bad = (msg: string): never => {
    throw new EngineError("E_IMAGE_DECODE", { msg });
  };
  if (!(b[0] === 0xff && b[1] === 0xd8)) bad("not a JPEG");
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let orientation = 1;
  let width = 0;
  let height = 0;
  let i = 2;
  for (;;) {
    if (i + 4 > b.length) bad("truncated JPEG");
    if (b[i] !== 0xff) bad("bad marker");
    const marker = b[i + 1]!;
    if (marker === 0xff) {
      i++; // fill byte
      continue;
    }
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    if (len < 2 || i + 2 + len > b.length) bad("bad segment length");
    const whole = b.subarray(i, i + 2 + len);
    if (marker === 0xe1 && orientation === 1) orientation = exifOrientation(b.subarray(i + 4, i + 2 + len));
    if ((marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) && width === 0) {
      height = (b[i + 5]! << 8) | b[i + 6]!;
      width = (b[i + 7]! << 8) | b[i + 8]!;
    }
    if (marker === 0xda) {
      parts.push(b.subarray(i)); // scan data to the end, untouched
      break;
    }
    const isApp = marker >= 0xe0 && marker <= 0xef;
    if (!(isApp && !KEEP_APP.has(marker)) && marker !== 0xfe) parts.push(whole);
    i += 2 + len;
  }
  if (width <= 0 || height <= 0) bad("no frame header");
  let n = 0;
  for (const p of parts) n += p.length;
  const clean = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    clean.set(p, o);
    o += p.length;
  }
  return { orientation, clean, width, height };
}

// ---------------------------------------------------------------------------
// Orientation and page layout
// ---------------------------------------------------------------------------

export type Matrix6 = [number, number, number, number, number, number];

/** Oriented size and the matrix that places the stored image (unit square,
 *  top row at y = 1) on a page of the displayed size, y up. */
export function orientImage(orientation: number, w: number, h: number): { width: number; height: number; matrix: Matrix6 } {
  const swap = orientation >= 5;
  const pw = swap ? h : w;
  const ph = swap ? w : h;
  // Stored pixel (c, r) -> displayed (X, Y), y down.
  const map = (c: number, r: number): [number, number] => {
    switch (orientation) {
      case 2: return [w - c, r];
      case 3: return [w - c, h - r];
      case 4: return [c, h - r];
      case 5: return [r, c];
      case 6: return [h - r, c];
      case 7: return [h - r, w - c];
      case 8: return [r, w - c];
      default: return [c, r];
    }
  };
  // Unit-square point (u, v) is stored pixel (u*w, (1-v)*h); page y = ph - Y.
  const at = (u: number, v: number): [number, number] => {
    const [X, Y] = map(u * w, (1 - v) * h);
    return [X, ph - Y];
  };
  const [e, f] = at(0, 0);
  const [x1, y1] = at(1, 0);
  const [x2, y2] = at(0, 1);
  return { width: pw, height: ph, matrix: [x1 - e, y1 - f, x2 - e, y2 - f, e, f] };
}

const PAGE = { a4: [595, 842], letter: [612, 792] } as const;

export interface Placement {
  pageW: number;
  pageH: number;
  /** Combined matrix: unit square to final page space. */
  matrix: Matrix6;
  /** Clip rect for "cover" layouts. */
  clip?: [number, number, number, number];
}

export function layoutPage(imgW: number, imgH: number, orientation: number, layout: ImageLayoutOptions): Placement {
  const o = orientImage(orientation, imgW, imgH);
  const size = layout.pageSize ?? "fit";
  if (size === "fit") return { pageW: o.width, pageH: o.height, matrix: o.matrix };
  const base = PAGE[size];
  const [pageW, pageH] = o.width > o.height ? [base[1], base[0]] : [base[0], base[1]];
  const m = layout.margin ?? 36;
  const aw = pageW - 2 * m;
  const ah = pageH - 2 * m;
  if (!(aw > 0 && ah > 0)) throw new EngineError("E_BAD_OPTIONS", { op: "merge", msg: "margin too large" });
  const cover = layout.fit === "cover";
  const s = cover ? Math.max(aw / o.width, ah / o.height) : Math.min(aw / o.width, ah / o.height);
  const tx = m + (aw - o.width * s) / 2;
  const ty = m + (ah - o.height * s) / 2;
  const [a, b, c, d, e, f] = o.matrix;
  return {
    pageW,
    pageH,
    matrix: [a * s, b * s, c * s, d * s, e * s + tx, f * s + ty],
    clip: cover ? [m, m, aw, ah] : undefined,
  };
}

const num = (n: number) => String(Math.round(n * 1e4) / 1e4);

export function placementContent(p: Placement): string {
  const clip = p.clip ? `${p.clip.map(num).join(" ")} re W n ` : "";
  return `q ${clip}${p.matrix.map(num).join(" ")} cm /Im0 Do Q`;
}

// ---------------------------------------------------------------------------
// Preparing and embedding
// ---------------------------------------------------------------------------

export interface PreparedImage {
  image: mupdf.Image;
  /** Stored size in pixels. */
  width: number;
  height: number;
  orientation: number;
}

/** Wrap RGBA pixels as a PNG that MuPDF can embed. */
function pngFromRgba(d: DecodedImage): Uint8Array {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, d.width, d.height], true);
  try {
    const px = pix.getPixels();
    // MuPDF pixmaps hold premultiplied alpha.
    for (let i = 0; i < d.width * d.height; i++) {
      const a = d.rgba[i * 4 + 3]!;
      px[i * 4] = Math.round((d.rgba[i * 4]! * a) / 255);
      px[i * 4 + 1] = Math.round((d.rgba[i * 4 + 1]! * a) / 255);
      px[i * 4 + 2] = Math.round((d.rgba[i * 4 + 2]! * a) / 255);
      px[i * 4 + 3] = a;
    }
    return pix.asPNG();
  } finally {
    pix.destroy();
  }
}

function checkSize(w: number, h: number): void {
  if (!(w > 0 && h > 0)) throw new EngineError("E_IMAGE_DECODE", { msg: "empty image" });
  if (w * h > MAX_IMAGE_PIXELS) throw new EngineError("E_IMAGE_TOO_LARGE", { msg: "over the pixel limit" });
}

/** Decode and clean an image MuPDF reads itself (JPEG, PNG, GIF, BMP).
 *  The caller destroys `image`. */
export function prepareNative(bytes: Uint8Array, opts: { keepMetadata?: boolean }): PreparedImage {
  const format = sniffImage(bytes);
  if (!format) throw new EngineError("E_UNSUPPORTED_FORMAT", { msg: "unrecognised image" });
  if (!NATIVE.includes(format)) throw new EngineError("E_UNSUPPORTED_FORMAT", { msg: `${format} needs the browser decoder` });
  try {
    if (format === "jpeg") {
      const scan = scanJpeg(bytes);
      checkSize(scan.width, scan.height);
      const image = new mupdf.Image(opts.keepMetadata ? bytes : scan.clean);
      return { image, width: scan.width, height: scan.height, orientation: scan.orientation };
    }
    const image = new mupdf.Image(bytes);
    const width = image.getWidth();
    const height = image.getHeight();
    try {
      checkSize(width, height);
    } catch (e) {
      image.destroy();
      throw e;
    }
    return { image, width, height, orientation: 1 };
  } catch (e) {
    if (e instanceof EngineError) throw e;
    throw new EngineError("E_IMAGE_DECODE", { msg: "decode failed", cause: e });
  }
}

/** As prepareNative, and WebP/AVIF through `decode` where the browser has one. */
export async function prepareImage(bytes: Uint8Array, opts: { keepMetadata?: boolean }, decode?: ImageDecoder): Promise<PreparedImage> {
  const format = sniffImage(bytes);
  if (!format) throw new EngineError("E_UNSUPPORTED_FORMAT", { msg: "unrecognised image" });
  if (NATIVE.includes(format)) return prepareNative(bytes, opts);
  if (!decode) throw new EngineError("E_UNSUPPORTED_FORMAT", { msg: `${format} needs the browser decoder` });
  try {
    const d = await decode(bytes);
    checkSize(d.width, d.height);
    return { image: new mupdf.Image(pngFromRgba(d)), width: d.width, height: d.height, orientation: 1 };
  } catch (e) {
    if (e instanceof EngineError) throw e;
    throw new EngineError("E_IMAGE_DECODE", { msg: "decode failed", cause: e });
  }
}

/** Add one page holding `img` to `out`. */
export function addImagePage(out: mupdf.PDFDocument, img: PreparedImage, layout: ImageLayoutOptions): void {
  const p = layoutPage(img.width, img.height, img.orientation, layout);
  const ref = out.addImage(img.image);
  const resources = out.addObject({ XObject: { Im0: ref } });
  out.insertPage(-1, out.addPage([0, 0, p.pageW, p.pageH], 0, resources, placementContent(p)));
}

/** Convert one image to a one-page PDF (the loader). */
export async function imageToPdf(bytes: Uint8Array, layout: ImageLayoutOptions = {}, decode?: ImageDecoder): Promise<Uint8Array> {
  const img = await prepareImage(bytes, layout, decode);
  try {
    return withDoc(new mupdf.PDFDocument(), (out) => {
      addImagePage(out, img, layout);
      return save(out, "garbage=deduplicate,compress");
    });
  } finally {
    img.image.destroy();
  }
}
