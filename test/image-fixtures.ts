// Image fixtures built with MuPDF, so no binary files are committed.
// The stored image is a 4 x 2 grid of 10 px blocks, every block a different
// colour, so any rotation or flip is visible in a render.

import * as mupdf from "mupdf";

export const GPS_CANARY = "GPSCANARY-4471";

export const BLOCK = 10;
export const COLS = 4;
export const ROWS = 2;
export const W = COLS * BLOCK;
export const H = ROWS * BLOCK;

/** Eight well-separated colours, one per block (row-major). */
export const PALETTE: [number, number, number][] = [
  [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0],
  [255, 0, 255], [0, 255, 255], [0, 0, 0], [255, 255, 255],
];

export function blockColor(col: number, row: number): [number, number, number] {
  return PALETTE[row * COLS + col]!;
}

export function gridPixmap(alpha = false): mupdf.Pixmap {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, W, H], alpha);
  const n = alpha ? 4 : 3;
  const px = pix.getPixels();
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const c = blockColor(Math.floor(x / BLOCK), Math.floor(y / BLOCK));
      const i = (y * W + x) * n;
      px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2];
      if (alpha) px[i + 3] = x < W / 2 ? 255 : 128;
    }
  }
  return pix;
}

/** Insert an APP1 EXIF segment (orientation + a GPS-like canary string). */
export function withExif(jpeg: Uint8Array, orientation: number): Uint8Array {
  const text = new TextEncoder().encode(GPS_CANARY);
  const exif = new Uint8Array([
    0x45, 0x78, 0x69, 0x66, 0, 0, // "Exif\0\0"
    0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, // big-endian TIFF header, IFD at 8
    0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0, // one entry: Orientation
    ...text,
  ]);
  const seg = new Uint8Array([0xff, 0xe1, (exif.length + 2) >> 8, (exif.length + 2) & 255, ...exif]);
  const comment = new TextEncoder().encode("COMMENT-" + GPS_CANARY);
  const com = new Uint8Array([0xff, 0xfe, (comment.length + 2) >> 8, (comment.length + 2) & 255, ...comment]);
  const out = new Uint8Array(jpeg.length + seg.length + com.length);
  out.set(jpeg.subarray(0, 2));
  out.set(seg, 2);
  out.set(com, 2 + seg.length);
  out.set(jpeg.subarray(2), 2 + seg.length + com.length);
  return out;
}

export function jpegFixture(orientation = 1, withMeta = true): Uint8Array {
  const pix = gridPixmap();
  const jpeg = pix.asJPEG(95, false);
  pix.destroy();
  return withMeta ? withExif(jpeg, orientation) : jpeg;
}

export function pngFixture(alpha = false): Uint8Array {
  const pix = gridPixmap(alpha);
  const png = pix.asPNG();
  pix.destroy();
  return png;
}

/** A large flat-ish JPEG with noise, for compression tests. */
export function bigJpeg(w = 1200, h = 900, quality = 95): Uint8Array {
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
  const px = pix.getPixels();
  let seed = 11;
  const noise = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 40) - 20;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    px[i] = (x * 255) / w + noise(); px[i + 1] = (y * 255) / h + noise(); px[i + 2] = 128 + noise();
  }
  const out = pix.asJPEG(quality, false);
  pix.destroy();
  return out;
}

/** Display (X, Y) -> stored (col, row), written from the EXIF orientation
 *  definitions (not from the code under test). */
export function storedFor(orientation: number, X: number, Y: number): [number, number] {
  switch (orientation) {
    case 2: return [W - 1 - X, Y];
    case 3: return [W - 1 - X, H - 1 - Y];
    case 4: return [X, H - 1 - Y];
    case 5: return [Y, X];
    case 6: return [Y, H - 1 - X];
    case 7: return [W - 1 - Y, H - 1 - X];
    case 8: return [W - 1 - Y, X];
    default: return [X, Y];
  }
}

export const displaySize = (o: number): [number, number] => (o >= 5 ? [H, W] : [W, H]);
