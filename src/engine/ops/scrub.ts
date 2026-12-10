// Metadata scrubber (SPEC-IMAGES §5.5): removes the document metadata and,
// from every JPEG inside the file, the EXIF, XMP, IPTC, thumbnail and comment
// segments. Page content is not touched.

import * as mupdf from "mupdf";
import type { Check, ScrubOptions } from "../../contracts.ts";
import { openPdf, pageTexts, sanitize, save, withDoc } from "../core.ts";
import { scanJpeg } from "../images.ts";
import { hiddenDataCheck, pageCountCheck } from "../verify/common.ts";
import type { Op } from "./types.ts";

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

/** Every image stream in the document that is a JPEG (DCTDecode). */
function jpegStreams(doc: mupdf.PDFDocument): mupdf.PDFObject[] {
  const found: mupdf.PDFObject[] = [];
  const n = doc.countObjects();
  for (let num = 1; num < n; num++) {
    const ref = doc.newIndirect(num);
    if (!ref.isStream() || ref.get("Subtype").asName() !== "Image") continue;
    const filter = ref.get("Filter");
    const name = filter.isArray() ? (filter.length === 1 ? filter.get(0).asName() : "") : filter.isNull() ? "" : filter.asName();
    if (name === "DCTDecode") found.push(ref);
  }
  return found;
}

function rawBytes(ref: mupdf.PDFObject): Uint8Array {
  const buf = ref.readRawStream();
  try {
    return buf.asUint8Array().slice();
  } finally {
    buf.destroy();
  }
}

/** JPEG segments that can carry metadata, in streams that still have any. */
function dirtyJpegs(doc: mupdf.PDFDocument): number {
  let dirty = 0;
  for (const ref of jpegStreams(doc)) {
    const raw = rawBytes(ref);
    try {
      if (scanJpeg(raw).clean.length !== raw.length) dirty++;
    } catch {
      // Not a parseable JPEG: nothing to strip, nothing to claim.
    }
  }
  return dirty;
}

export const scrub: Op<ScrubOptions> = ([input], _options, ctx) => {
  let stripped = 0;
  const { out, texts } = withDoc(openPdf(input!), (doc) => {
    const texts = pageTexts(doc);
    for (const ref of jpegStreams(doc)) {
      const raw = rawBytes(ref);
      let clean: Uint8Array;
      try {
        clean = scanJpeg(raw).clean;
      } catch {
        continue;
      }
      if (clean.length !== raw.length) {
        ref.writeRawStream(clean);
        stripped++;
      }
    }
    ctx.progress(0.5);
    sanitize(doc);
    return { out: save(doc), texts };
  });

  const checks = withDoc(openPdf(out), (doc): Check[] => {
    const dirty = dirtyJpegs(doc);
    const after = pageTexts(doc);
    const differ = texts.flatMap((t, i) => (norm(t) === norm(after[i] ?? "") ? [] : [i + 1]));
    return [
      pageCountCheck(doc, texts.length),
      hiddenDataCheck(doc),
      {
        id: "image-metadata",
        label: "No EXIF, GPS or comments inside images",
        pass: dirty === 0,
        detail: dirty ? `${dirty} image(s) still carry metadata` : "None present",
      },
      {
        id: "page-text",
        label: "Text is unchanged on every page",
        pass: differ.length === 0,
        detail: differ.length ? `Different on page(s) ${differ.join(", ")}` : "All pages match",
      },
    ];
  });
  ctx.progress(1);
  return { outputs: [out], report: { checks, warnings: [], stats: { images_cleaned: stripped } } };
};
