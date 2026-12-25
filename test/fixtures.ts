// Builds test PDFs programmatically with MuPDF, so no binary fixtures are
// committed and every tricky case is explicit. Each fixture hides a known
// secret somewhere a naive redactor would miss.

import * as mupdf from "mupdf";

export const SECRET = "SECRET-7731";

/** Strings that must never appear in logs (SPEC §8.4 privacy test). */
export const CANARY = {
  text: "CANARYTEXT-5521",
  name: "CANARYNAME-5521.pdf",
  password: "CANARYPW-5521",
} as const;

type Box = [number, number, number, number];

interface PageSpec {
  /** Content stream text. Use (...) Tj with font /F1. */
  content: string;
  mediabox?: Box;
  cropbox?: Box;
  rotate?: 0 | 90 | 180 | 270;
  /** Extra resources merged into the page resources. */
  resources?: (doc: mupdf.PDFDocument) => Record<string, unknown>;
}

function textLine(x: number, y: number, s: string, size = 12): string {
  return `BT /F1 ${size} Tf ${x} ${y} Td (${s}) Tj ET\n`;
}

function build(pages: PageSpec[], extra?: (doc: mupdf.PDFDocument) => void): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  for (const p of pages) {
    const res = doc.addObject({ Font: { F1: font }, ...(p.resources?.(doc) ?? {}) });
    const pageObj = doc.addPage(p.mediabox ?? [0, 0, 612, 792], p.rotate ?? 0, res, p.content);
    if (p.cropbox) pageObj.put("CropBox", p.cropbox);
    doc.insertPage(-1, pageObj);
  }
  extra?.(doc);
  const out = doc.saveToBuffer("").asUint8Array().slice();
  doc.destroy();
  return out;
}

function photoDoc(masked: boolean): Uint8Array {
  const doc = new mupdf.PDFDocument();
  const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
  const w = 1600, h = 1200;
  const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
  const px = pix.getPixels();
  let seed = 7;
  const noise = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 32) - 16;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 3;
    px[i] = (x * 255) / w + noise();
    px[i + 1] = (y * 255) / h + noise();
    px[i + 2] = 128 + noise();
  }
  let image = new mupdf.Image(pix);
  if (masked) {
    const m = new mupdf.Pixmap(mupdf.ColorSpace.DeviceGray, [0, 0, w, h], false);
    m.clear(200);
    image = new mupdf.Image(pix, new mupdf.Image(m));
  }
  const img = doc.addImage(image);
  // A soft mask must be DeviceGray (ISO 32000 §11.6.5.3); MuPDF writes ICC.
  if (masked) img.get("SMask").put("ColorSpace", doc.newName("DeviceGray"));
  const res = doc.addObject({ Font: { F1: font }, XObject: { Im1: img } });
  // 288 x 216 pt = 4 x 3 in.
  const content = "q 288 0 0 216 72 400 cm /Im1 Do Q\n" + textLine(72, 700, "Photo page caption");
  doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, res, content));
  const out = doc.saveToBuffer("").asUint8Array().slice();
  doc.destroy();
  return out;
}

export function numbered(n: number): Uint8Array {
  return build(Array.from({ length: n }, (_, i) => ({ content: textLine(72, 700, `Page ${i + 1} of ${n}`) })));
}

const STD_PAGE = textLine(72, 700, `Public intro ${SECRET} public outro`) + textLine(72, 680, "Second line stays readable");

export const fixtures: Record<string, () => Uint8Array> = {
  plain: () => build([{ content: STD_PAGE }]),

  /** `n` pages, each saying "Page <k> of <n>" (1-based). */
  numbered: () => numbered(5),

  /** ~200 pages, for performance (SPEC §9). */
  large: () => numbered(200),

  /** A 1600x1200 photo-like image drawn at 4x3 inches (400 dpi), plus text.
   *  Saved uncompressed, so lossless compression has work to do. */
  photo: () => photoDoc(false),

  /** Like `photo`, but the image has a soft mask (transparency). */
  photoMasked: () => photoDoc(true),

  canary: () =>
    build([{ content: textLine(72, 700, `Intro ${CANARY.text} outro`) }], (doc) => {
      doc.setMetaData("info:Title", CANARY.name);
    }),

  rotated: () => build([{ content: STD_PAGE, rotate: 90 }]),

  cropboxOffset: () =>
    build([{ content: textLine(150, 600, `Public intro ${SECRET} public outro`) + textLine(150, 580, "Second line stays readable"), cropbox: [100, 100, 500, 700] }]),

  repeated: () => build([{ content: STD_PAGE + textLine(72, 640, `Mentioned again: ${SECRET}`) }]),

  /** The secret is boxed on page 1, but repeats, unredacted, on page 2. */
  leakOnPageTwo: () => build([{ content: STD_PAGE }, { content: textLine(72, 700, `Mentioned again: ${SECRET}`) }]),

  multiPage: () => build([{ content: STD_PAGE }, { content: textLine(72, 700, "Page two has no secret") }]),

  // Text drawn from inside a Form XObject, not the page content stream.
  formXObject: () => {
    const doc = new mupdf.PDFDocument();
    const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
    const xobj = doc.addStream(textLine(72, 700, `Public intro ${SECRET} public outro`), {
      Type: "XObject", Subtype: "Form", BBox: [0, 0, 612, 792], Resources: { Font: { F1: font } },
    });
    const res = doc.addObject({ Font: { F1: font }, XObject: { X1: xobj } });
    doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, res, "/X1 Do\n" + textLine(72, 680, "Second line stays readable")));
    const out = doc.saveToBuffer("").asUint8Array().slice();
    doc.destroy();
    return out;
  },

  // Secret hidden in every non-page place: Info, XMP, bookmarks, attachment,
  // JavaScript, a comment annotation, a link, and a form field value.
  hiddenData: () =>
    build([{ content: STD_PAGE }], (doc) => {
      doc.setMetaData("info:Title", `Title ${SECRET}`);
      doc.setMetaData("info:Author", `Author ${SECRET}`);
      const root = doc.getTrailer().get("Root");
      root.put("Metadata", doc.addStream(`<x:xmpmeta>${SECRET}</x:xmpmeta>`, { Type: "Metadata", Subtype: "XML" }));
      const it = doc.outlineIterator();
      it.insert({ title: `Bookmark ${SECRET}`, uri: undefined, open: true });
      it.destroy();
      doc.addEmbeddedFile("notes.txt", "text/plain", `attachment ${SECRET}`, new Date(), new Date());
      root.put("OpenAction", doc.addObject({ S: "JavaScript", JS: `app.alert('${SECRET}')` }));
      const field = doc.addObject({ FT: "Tx", T: "name", V: `Field ${SECRET}` });
      root.put("AcroForm", doc.addObject({ Fields: [field] }));

      const page = doc.loadPage(0);
      const note = page.createAnnotation("Text");
      note.setRect([300, 300, 320, 320]);
      note.setContents(`Comment ${SECRET}`);
      note.update();
      page.createLink([72, 400, 200, 420], `https://example.com/${SECRET}`);
      page.update();
      page.destroy();
    }),

  // An earlier revision (kept by an incremental save) contains the secret on
  // a second line that the current revision overwrote.
  incremental: () => {
    const base = build([{ content: STD_PAGE + textLine(72, 600, `Old revision ${SECRET}-OLD`) }]);
    const doc = new mupdf.PDFDocument(base);
    const pageObj = doc.findPage(0);
    pageObj.put("Contents", doc.addStream(STD_PAGE, {}));
    const out = doc.saveToBuffer("incremental").asUint8Array().slice();
    doc.destroy();
    return out;
  },

  // A raster image with a dark "secret" block; redaction must black out the
  // pixels, not just cover them.
  image: () => {
    const doc = new mupdf.PDFDocument();
    const font = doc.addSimpleFont(new mupdf.Font("Helvetica"));
    const w = 200, h = 100;
    const pix = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, w, h], false);
    pix.clear(255);
    const px = pix.getPixels();
    // Mid-grey block in the left half: the "secret".
    for (let y = 30; y < 70; y++) for (let x = 20; x < 90; x++) {
      const i = (y * w + x) * 3; px[i] = 128; px[i + 1] = 128; px[i + 2] = 128;
    }
    const img = doc.addImage(new mupdf.Image(pix));
    const res = doc.addObject({ Font: { F1: font }, XObject: { Im1: img } });
    // Image placed at x 100..300, y(PDF) 400..500 → page space y 292..392.
    const content = "q 200 0 0 100 100 400 cm /Im1 Do Q\n" + textLine(72, 700, "Image page");
    doc.insertPage(-1, doc.addPage([0, 0, 612, 792], 0, res, content));
    const out = doc.saveToBuffer("").asUint8Array().slice();
    doc.destroy();
    return out;
  },

  // Has an optional-content group (a layer) that is switched off.
  hiddenLayer: () =>
    build([{ content: STD_PAGE }], (doc) => {
      const ocg = doc.addObject({ Type: "OCG", Name: "Hidden" });
      doc.getTrailer().get("Root").put("OCProperties", { OCGs: [ocg], D: { OFF: [ocg] } });
    }),

  /** User password "u", owner password "o", owner allows printing only. */
  restricted: () => {
    const doc = new mupdf.PDFDocument(build([{ content: STD_PAGE }]));
    const out = doc.saveToBuffer("encrypt=aes-256,user-password=u,owner-password=o,permissions=-3900").asUint8Array().slice();
    doc.destroy();
    return out;
  },

  encrypted: () => {
    const doc = new mupdf.PDFDocument(build([{ content: STD_PAGE }]));
    const out = doc.saveToBuffer("encrypt=aes-256,user-password=pw,owner-password=owner").asUint8Array().slice();
    doc.destroy();
    return out;
  },
};

/** Page-space boxes covering every occurrence of `needle` on a page,
 *  padded by 1pt — i.e. what a careful user would draw. */
export function boxesFor(bytes: Uint8Array, pageIndex: number, needle: string, password?: string): Box[] {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  if (password) doc.authenticatePassword(password);
  const page = doc.loadPage(pageIndex);
  const hits = page.search(needle, "");
  page.destroy();
  doc.destroy();
  return hits.map((quads) => {
    const xs = quads.flatMap((q) => [q[0], q[2], q[4], q[6]]);
    const ys = quads.flatMap((q) => [q[1], q[3], q[5], q[7]]);
    return [Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) + 1, Math.max(...ys) + 1] as Box;
  });
}

/** Full text of a PDF as MuPDF sees it. */
export function mupdfText(bytes: Uint8Array): string {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  let s = "";
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i);
    const st = page.toStructuredText("");
    s += st.asText() + "\n";
    st.destroy();
    page.destroy();
  }
  doc.destroy();
  return s;
}

/** Every byte of the PDF with all streams decompressed, as latin1 text. */
export function rawDecompressed(bytes: Uint8Array): string {
  const doc = new mupdf.PDFDocument(bytes);
  const raw = doc.saveToBuffer("decompress,ascii").asUint8Array();
  doc.destroy();
  return Buffer.from(raw).toString("latin1");
}
