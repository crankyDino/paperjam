// Checks shared by several ops. Every check re-opens the output bytes as a
// new document rather than trusting the code that produced them.

import type * as mupdf from "mupdf";
import type { Check } from "../../contracts.ts";
import { ROOT_KEYS_TO_STRIP } from "../core.ts";

export function pageCountCheck(doc: mupdf.PDFDocument, expected: number): Check {
  const pages = doc.countPages();
  return { id: "page-count", label: "Page count", pass: pages === expected, detail: `${pages} of ${expected} pages` };
}

export function hiddenDataCheck(doc: mupdf.PDFDocument): Check {
  const trailer = doc.getTrailer();
  const root = trailer.get("Root");
  const leftovers: string[] = [];
  if (!trailer.get("Info").isNull()) leftovers.push("Info");
  for (const key of ROOT_KEYS_TO_STRIP) if (!root.get(key).isNull()) leftovers.push(key);
  let annotCount = 0;
  for (let i = 0; i < doc.countPages(); i++) {
    const annots = doc.findPage(i).get("Annots");
    if (!annots.isNull()) annotCount += Math.max(annots.length, 1);
  }
  if (annotCount) leftovers.push(`${annotCount} annotation(s)`);
  return {
    id: "hidden-data",
    label: "Metadata, bookmarks, attachments, forms, scripts",
    pass: leftovers.length === 0,
    detail: leftovers.length ? "Still present: " + leftovers.join(", ") : "None present",
  };
}

/** Number of non-whitespace characters MuPDF can extract from each page. */
export function charCounts(doc: mupdf.PDFDocument): number[] {
  const counts: number[] = [];
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i);
    const st = page.toStructuredText("preserve-whitespace");
    let n = 0;
    st.walk({ onChar: (c) => { if (!/\s/.test(c)) n++; } });
    st.destroy();
    page.destroy();
    counts.push(n);
  }
  return counts;
}

export function noTextCheck(doc: mupdf.PDFDocument): Check {
  const counts = charCounts(doc);
  const total = counts.reduce((a, b) => a + b, 0);
  const pages = counts.flatMap((n, i) => (n ? [i + 1] : []));
  return {
    id: "no-text",
    label: "No extractable text in file",
    pass: total === 0,
    detail: total ? `${total} character(s) found on page(s) ${pages.join(", ")}` : "0 characters",
  };
}
