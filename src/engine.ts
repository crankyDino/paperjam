// Redaction engine: a thin, DOM-free wrapper around MuPDF.
//
// Everything here works in "page space": MuPDF's page coordinate system
// (points, origin at the top-left of the visible page, y pointing down,
// page rotation already applied). The UI converts canvas pixels to page
// space; this module never sees pixels from the screen.

import * as mupdf from "mupdf";
import type { Rect, RenderedPage, VerifyCheck, VerifyReport } from "./types.ts";

export class PasswordRequiredError extends Error {
  constructor() {
    super("This PDF is password protected.");
  }
}

/** Save options for the final output: full rewrite, no incremental update,
 *  unused objects dropped, content streams cleaned, encryption removed. */
const SAVE_OPTIONS = "garbage=deduplicate,compress,clean,sanitize,encrypt=none";

/** Document-catalog keys that can carry text or behaviour outside the
 *  visible page content. OCProperties is deliberately NOT here: deleting it
 *  would make hidden layers visible. See hasHiddenLayers(). */
const ROOT_KEYS_TO_STRIP = [
  "Metadata", "Outlines", "Names", "Dests", "OpenAction", "AA", "AcroForm",
  "StructTreeRoot", "MarkInfo", "PieceInfo", "PageLabels", "Threads",
  "SpiderInfo", "Perms", "Legal", "Collection", "URI", "Lang",
] as const;

/** Per-page keys that can carry text, old renderings or behaviour. */
const PAGE_KEYS_TO_STRIP = ["Annots", "Thumb", "PieceInfo", "AA", "Metadata", "B"] as const;

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}

function pointInRect(x: number, y: number, r: Rect): boolean {
  return x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3];
}

function quadCenter(q: mupdf.Quad): [number, number] {
  return [(q[0] + q[2] + q[4] + q[6]) / 4, (q[1] + q[3] + q[5] + q[7]) / 4];
}

function toPDF(doc: mupdf.Document): mupdf.PDFDocument {
  const pdf = doc.asPDF();
  if (!pdf) throw new Error("That file is not a PDF.");
  return pdf;
}

/** Render a page to RGBA pixels (always opaque, white paper). */
function renderPage(page: mupdf.Page, scale: number): RenderedPage {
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

/** Collect the visible text whose glyph centers fall inside `rects`,
 *  one string per (rect, line). Used to warn when redacted text still
 *  appears elsewhere in the output. */
function textInside(page: mupdf.Page, rects: Rect[]): string[] {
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

/** An open, editable PDF that redactions are applied to. */
export class RedactionSession {
  private readonly doc: mupdf.PDFDocument;

  private constructor(doc: mupdf.PDFDocument) {
    this.doc = doc;
  }

  /** Open a PDF. Throws PasswordRequiredError if a (correct) password is needed. */
  static open(bytes: Uint8Array, password?: string): RedactionSession {
    const doc = toPDF(mupdf.Document.openDocument(bytes, "application/pdf"));
    if (doc.needsPassword()) {
      if (!password || !doc.authenticatePassword(password)) {
        doc.destroy();
        throw new PasswordRequiredError();
      }
    }
    // Turn annotations and form fields into ordinary page content, so what
    // you see is exactly what gets redacted, and comment/field text that
    // isn't visible doesn't survive in annotation objects.
    doc.bake(true, true);
    return new RedactionSession(doc);
  }

  get pageCount(): number {
    return this.doc.countPages();
  }

  /** True if the document has optional-content layers. Hidden layers may hold
   *  content the user cannot see (and so cannot redact). */
  hasHiddenLayers(): boolean {
    const oc = this.doc.getTrailer().get("Root", "OCProperties");
    return !oc.isNull();
  }

  render(pageIndex: number, scale: number): RenderedPage {
    const page = this.doc.loadPage(pageIndex);
    try {
      return renderPage(page, scale);
    } finally {
      page.destroy();
    }
  }

  textInside(pageIndex: number, rects: Rect[]): string[] {
    const page = this.doc.loadPage(pageIndex);
    try {
      return textInside(page, rects);
    } finally {
      page.destroy();
    }
  }

  /** Permanently remove everything under `rects` on one page: text glyphs,
   *  image pixels and covered vector art. Black boxes are drawn in their place. */
  applyRedactions(pageIndex: number, rects: Rect[]): void {
    if (rects.length === 0) return;
    const page = this.doc.loadPage(pageIndex);
    try {
      for (const r of rects) {
        const annot = page.createAnnotation("Redact");
        annot.setRect(r);
      }
      page.applyRedactions(
        true,
        mupdf.PDFPage.REDACT_IMAGE_PIXELS,
        mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED,
        mupdf.PDFPage.REDACT_TEXT_REMOVE,
      );
    } finally {
      page.destroy();
    }
  }

  /** Export keeping real text: sanitized copy of the redacted document. */
  exportTrue(): Uint8Array {
    const copy = new mupdf.PDFDocument(this.doc.saveToBuffer("encrypt=none"));
    try {
      sanitize(copy);
      return copy.saveToBuffer(SAVE_OPTIONS).asUint8Array().slice();
    } finally {
      copy.destroy();
    }
  }

  /** Export every page as a flat JPEG image (no text at all). */
  exportFlatten(scale: number, jpegQuality: number): Uint8Array {
    const out = new mupdf.PDFDocument();
    try {
      for (let i = 0; i < this.pageCount; i++) {
        const page = this.doc.loadPage(i);
        const bounds = page.getBounds();
        const pix = page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
        const jpeg = pix.asJPEG(Math.round(jpegQuality * 100));
        pix.destroy();
        page.destroy();

        const w = bounds[2] - bounds[0];
        const h = bounds[3] - bounds[1];
        const image = new mupdf.Image(jpeg);
        const imageRef = out.addImage(image);
        image.destroy();
        const resources = out.addObject({ XObject: { Im0: imageRef } });
        const contents = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
        out.insertPage(-1, out.addPage([0, 0, w, h], 0, resources, contents));
      }
      return out.saveToBuffer(SAVE_OPTIONS).asUint8Array().slice();
    } finally {
      out.destroy();
    }
  }

  destroy(): void {
    this.doc.destroy();
  }
}

/** Strip everything that can carry text or behaviour outside page content. */
function sanitize(doc: mupdf.PDFDocument): void {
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

// ---------------------------------------------------------------------------
// Verification: re-open the exported bytes as a brand-new document and check
// them, rather than trusting the code that produced them.
// ---------------------------------------------------------------------------

export interface VerifyInput {
  output: Uint8Array;
  mode: "true" | "flatten";
  /** Redaction rects per page index, in page space. */
  boxes: Map<number, Rect[]>;
  /** Text that was under the boxes before redaction. */
  redactedStrings: string[];
  expectedPageCount: number;
}

const BLACK_THRESHOLD = 40; // max channel value still counted as "black"

export function verify(input: VerifyInput): VerifyReport {
  const checks: VerifyCheck[] = [];
  const warnings: string[] = [];
  const doc = toPDF(mupdf.Document.openDocument(input.output, "application/pdf"));

  try {
    // 1. Page count.
    const pages = doc.countPages();
    checks.push({
      name: "Page count",
      ok: pages === input.expectedPageCount,
      detail: `${pages} of ${input.expectedPageCount} pages`,
    });

    // 2. Hidden document data.
    const trailer = doc.getTrailer();
    const root = trailer.get("Root");
    const leftovers: string[] = [];
    if (!trailer.get("Info").isNull()) leftovers.push("Info");
    for (const key of ROOT_KEYS_TO_STRIP) if (!root.get(key).isNull()) leftovers.push(key);
    let annotCount = 0;
    for (let i = 0; i < pages; i++) {
      const annots = doc.findPage(i).get("Annots");
      if (!annots.isNull()) annotCount += Math.max(annots.length, 1);
    }
    if (annotCount) leftovers.push(`${annotCount} annotation(s)`);
    checks.push({
      name: "Metadata, bookmarks, attachments, forms, scripts",
      ok: leftovers.length === 0,
      detail: leftovers.length ? "Still present: " + leftovers.join(", ") : "None present",
    });

    // 3. Text under boxes (true mode) / any text at all (flatten mode).
    let leakedChars = 0;
    const leakedPages = new Set<number>();
    let totalChars = 0;
    for (let i = 0; i < pages; i++) {
      const rects = input.boxes.get(i) ?? [];
      if (input.mode === "true" && rects.length === 0) continue;
      const page = doc.loadPage(i);
      const stext = page.toStructuredText("preserve-whitespace");
      stext.walk({
        onChar: (c, _o, _f, _s, quad) => {
          if (/\s/.test(c)) return;
          totalChars++;
          if (input.mode === "flatten") {
            leakedChars++;
            leakedPages.add(i + 1);
            return;
          }
          const [cx, cy] = quadCenter(quad);
          if (rects.some((r) => pointInRect(cx, cy, r))) {
            leakedChars++;
            leakedPages.add(i + 1);
          }
        },
      });
      stext.destroy();
      page.destroy();
    }
    checks.push({
      name: input.mode === "flatten" ? "No extractable text in file" : "No text left under any box",
      ok: leakedChars === 0,
      detail: leakedChars
        ? `${leakedChars} character(s) found on page(s) ${[...leakedPages].join(", ")}`
        : input.mode === "flatten"
          ? "0 characters"
          : "0 characters under boxes",
    });

    // 4. Every box renders solid black.
    const notBlack: string[] = [];
    for (const [pageIndex, rects] of input.boxes) {
      if (rects.length === 0 || pageIndex >= pages) continue;
      const page = doc.loadPage(pageIndex);
      const r = renderPage(page, 2);
      page.destroy();
      rects.forEach((rect, boxNo) => {
        if (!regionIsBlack(r, rect)) notBlack.push(`page ${pageIndex + 1} box ${boxNo + 1}`);
      });
    }
    checks.push({
      name: "Every box is solid black in the output",
      ok: notBlack.length === 0,
      detail: notBlack.length ? "Not black: " + notBlack.join(", ") : "All boxes black",
    });

    // 5. Redacted text that is still visible elsewhere (warning only: the
    //    same words can legitimately appear in text you chose not to redact).
    if (input.mode === "true") {
      const unique = [...new Set(input.redactedStrings.filter((s) => s.length >= 3))];
      for (const needle of unique) {
        const hitPages: number[] = [];
        for (let i = 0; i < pages; i++) {
          const page = doc.loadPage(i);
          if (page.search(needle, "").length > 0) hitPages.push(i + 1);
          page.destroy();
        }
        if (hitPages.length) {
          warnings.push(`"${needle}" still appears unredacted on page ${hitPages.join(", ")}.`);
        }
      }
    }
  } finally {
    doc.destroy();
  }

  return { ok: checks.every((c) => c.ok), checks, warnings };
}

/** Check the interior of `rect` (page space) is black in a rendered page.
 *  A 1pt inset avoids anti-aliased edges. */
function regionIsBlack(r: RenderedPage, rect: Rect): boolean {
  const inset = 1;
  const x0 = Math.ceil((rect[0] + inset) * r.scale - r.originX);
  const y0 = Math.ceil((rect[1] + inset) * r.scale - r.originY);
  const x1 = Math.floor((rect[2] - inset) * r.scale - r.originX);
  const y1 = Math.floor((rect[3] - inset) * r.scale - r.originY);
  for (let y = Math.max(0, y0); y < Math.min(r.height, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(r.width, x1); x++) {
      const i = (y * r.width + x) * 4;
      if (r.rgba[i]! > BLACK_THRESHOLD || r.rgba[i + 1]! > BLACK_THRESHOLD || r.rgba[i + 2]! > BLACK_THRESHOLD) {
        return false;
      }
    }
  }
  return true;
}
