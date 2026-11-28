// MuPDF primitives shared by every op: open, save, render, text lookup,
// sanitising. DOM-free and framework-free (SPEC §3.3).
//
// Everything works in "page space": MuPDF's page coordinate system (points,
// origin at the top-left of the visible page, y pointing down, page rotation
// already applied).

import * as mupdf from "mupdf";
import type { Rect, RenderedPage } from "../contracts.ts";
import { EngineError } from "./errors.ts";

/** Final-output save: full rewrite, no incremental update, unused objects
 *  dropped, content streams cleaned, no encryption. */
export const SAVE_OPTIONS = "garbage=deduplicate,compress,clean,sanitize,encrypt=none";

/** Document-catalog keys that can carry text or behaviour outside the
 *  visible page content. OCProperties is deliberately NOT here: deleting it
 *  would make hidden layers visible. */
export const ROOT_KEYS_TO_STRIP = [
  "Metadata", "Outlines", "Names", "Dests", "OpenAction", "AA", "AcroForm",
  "StructTreeRoot", "MarkInfo", "PieceInfo", "PageLabels", "Threads",
  "SpiderInfo", "Perms", "Legal", "Collection", "URI", "Lang",
] as const;

/** Per-page keys that can carry text, old renderings or behaviour. */
const PAGE_KEYS_TO_STRIP = ["Annots", "Thumb", "PieceInfo", "AA", "Metadata", "B"] as const;

export function looksLikePdf(bytes: Uint8Array): boolean {
  // The header may be preceded by junk; readers accept it within 1 KB.
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  return head.includes("%PDF-");
}

/**
 * Open PDF bytes. Throws EngineError: E_NOT_PDF, E_PDF_CORRUPT,
 * E_PASSWORD_REQUIRED (locked, no password given) or E_PASSWORD_WRONG.
 */
export function openPdf(bytes: Uint8Array, password?: string): mupdf.PDFDocument {
  if (!looksLikePdf(bytes)) throw new EngineError("E_NOT_PDF");
  let doc: mupdf.PDFDocument;
  try {
    doc = new mupdf.PDFDocument(bytes);
  } catch (cause) {
    throw new EngineError("E_PDF_CORRUPT", { msg: "open failed", cause });
  }
  if (doc.needsPassword()) {
    if (password === undefined) {
      doc.destroy();
      throw new EngineError("E_PASSWORD_REQUIRED");
    }
    if (!doc.authenticatePassword(password)) {
      doc.destroy();
      throw new EngineError("E_PASSWORD_WRONG", { msg: "authentication failed" });
    }
  }
  try {
    if (doc.countPages() < 1) throw new Error("no pages");
  } catch (cause) {
    doc.destroy();
    throw new EngineError("E_PDF_CORRUPT", { msg: "no readable pages", cause });
  }
  return doc;
}

/** Save to an owned Uint8Array (MuPDF buffers are views into WASM memory). */
export function save(doc: mupdf.PDFDocument, options = SAVE_OPTIONS): Uint8Array {
  const buf = doc.saveToBuffer(options);
  try {
    return buf.asUint8Array().slice();
  } finally {
    buf.destroy();
  }
}

export function withDoc<T>(doc: mupdf.PDFDocument, fn: (doc: mupdf.PDFDocument) => T): T {
  try {
    return fn(doc);
  } finally {
    doc.destroy();
  }
}

export function withPage<T>(doc: mupdf.PDFDocument, index: number, fn: (page: mupdf.PDFPage) => T): T {
  const page = doc.loadPage(index);
  try {
    return fn(page);
  } finally {
    page.destroy();
  }
}

export function hasLayers(doc: mupdf.PDFDocument): boolean {
  return !doc.getTrailer().get("Root", "OCProperties").isNull();
}

export function pointInRect(x: number, y: number, r: Rect): boolean {
  return x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3];
}

export function quadCenter(q: mupdf.Quad): [number, number] {
  return [(q[0] + q[2] + q[4] + q[6]) / 4, (q[1] + q[3] + q[5] + q[7]) / 4];
}

/** Render a page to RGBA pixels (always opaque, white paper). */
export function renderPage(page: mupdf.Page, scale: number): RenderedPage {
  const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
  try {
    const width = pix.getWidth();
    const height = pix.getHeight();
    const stride = pix.getStride();
    const src = pix.getPixels();
    const rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      let s = y * stride;
      let d = y * width * 4;
      for (let x = 0; x < width; x++) {
        rgba[d] = src[s]!;
        rgba[d + 1] = src[s + 1]!;
        rgba[d + 2] = src[s + 2]!;
        rgba[d + 3] = 255;
        s += 3;
        d += 4;
      }
    }
    return { width, height, rgba, scale, originX: pix.getX(), originY: pix.getY() };
  } finally {
    pix.destroy();
  }
}

/** Visible text whose glyph centres fall inside `rects`, one string per
 *  (rect, line). Used to warn when redacted text still appears elsewhere. */
export function textInside(page: mupdf.Page, rects: Rect[]): string[] {
  if (rects.length === 0) return [];
  const stext = page.toStructuredText("preserve-whitespace");
  const perRectLine: string[][] = rects.map(() => []);
  let current: string[] = rects.map(() => "");
  const flush = () => {
    current.forEach((s, i) => {
      const t = s.replace(/\s+/g, " ").trim();
      if (t) perRectLine[i]!.push(t);
    });
    current = rects.map(() => "");
  };
  stext.walk({
    beginLine: () => flush(),
    onChar: (c, _origin, _font, _size, quad) => {
      const [cx, cy] = quadCenter(quad);
      rects.forEach((r, i) => {
        if (pointInRect(cx, cy, r)) current[i] += c;
      });
    },
    endLine: () => flush(),
  });
  stext.destroy();
  return perRectLine.flat();
}

/** Strip everything that can carry text or behaviour outside page content. */
export function sanitize(doc: mupdf.PDFDocument): void {
  const trailer = doc.getTrailer();
  trailer.delete("Info");
  trailer.delete("ID");

  const root = trailer.get("Root");
  for (const key of ROOT_KEYS_TO_STRIP) root.delete(key);

  for (let i = 0; i < doc.countPages(); i++) {
    const pageObj = doc.findPage(i);
    for (const key of PAGE_KEYS_TO_STRIP) pageObj.delete(key);
  }

  // XMP metadata and application data can also hang off images, fonts and
  // form XObjects. Walk every object and drop them.
  const n = doc.countObjects();
  for (let num = 1; num < n; num++) {
    const obj = doc.newIndirect(num).resolve();
    if (obj.isDictionary() || obj.isStream()) {
      obj.delete("Metadata");
      obj.delete("PieceInfo");
    }
  }

  // Embedded font programs keep glyphs for every character originally used,
  // including redacted ones. Re-subset to what is still drawn.
  doc.subsetFonts();
}

/** Text of each page as MuPDF extracts it. */
export function pageTexts(doc: mupdf.PDFDocument): string[] {
  const out: string[] = [];
  for (let i = 0; i < doc.countPages(); i++) {
    out.push(
      withPage(doc, i, (page) => {
        const st = page.toStructuredText("");
        try {
          return st.asText();
        } finally {
          st.destroy();
        }
      }),
    );
  }
  return out;
}

export const kb = (n: number) => Math.round(n / 1024);
