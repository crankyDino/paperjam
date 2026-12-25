// Post-redaction checks (SPEC §6.1): open the output from scratch and
// confirm nothing survived under the boxes.

import type * as mupdf from "mupdf";
import type { Check, Rect, RenderedPage, ReportWarning } from "../../contracts.ts";
import { openPdf, pointInRect, quadCenter, renderPage, withDoc } from "../core.ts";
import { hiddenDataCheck, noTextCheck, pageCountCheck } from "./common.ts";

export interface RedactionVerifyInput {
  output: Uint8Array;
  mode: "true" | "flatten";
  /** Redaction rects per page index, in page space. */
  boxes: Map<number, Rect[]>;
  /** Text that was under the boxes before redaction. */
  redactedStrings: string[];
  expectedPageCount: number;
}

export interface RedactionVerifyResult {
  checks: Check[];
  warnings: ReportWarning[];
}

const BLACK_THRESHOLD = 40; // max channel value still counted as "black"

export function verifyRedaction(input: RedactionVerifyInput): RedactionVerifyResult {
  return withDoc(openPdf(input.output), (doc) => {
    const checks: Check[] = [pageCountCheck(doc, input.expectedPageCount), hiddenDataCheck(doc)];
    const pages = doc.countPages();
    checks.push(input.mode === "flatten" ? noTextCheck(doc) : textUnderBoxesCheck(doc, input.boxes));
    checks.push(boxesBlackCheck(doc, input.boxes, pages));
    const warnings = input.mode === "true" ? leakWarnings(doc, input.redactedStrings) : [];
    return { checks, warnings };
  });
}

function textUnderBoxesCheck(doc: mupdf.PDFDocument, boxes: Map<number, Rect[]>): Check {
  let leaked = 0;
  const leakedPages = new Set<number>();
  for (let i = 0; i < doc.countPages(); i++) {
    const rects = boxes.get(i) ?? [];
    if (rects.length === 0) continue;
    const page = doc.loadPage(i);
    const stext = page.toStructuredText("preserve-whitespace");
    stext.walk({
      onChar: (c, _o, _f, _s, quad) => {
        if (/\s/.test(c)) return;
        const [cx, cy] = quadCenter(quad);
        if (rects.some((r) => pointInRect(cx, cy, r))) {
          leaked++;
          leakedPages.add(i + 1);
        }
      },
    });
    stext.destroy();
    page.destroy();
  }
  return {
    id: "text-under-boxes",
    label: "No text left under any box",
    pass: leaked === 0,
    detail: leaked ? `${leaked} character(s) found on page(s) ${[...leakedPages].join(", ")}` : "0 characters under boxes",
  };
}

function boxesBlackCheck(doc: mupdf.PDFDocument, boxes: Map<number, Rect[]>, pages: number): Check {
  const notBlack: string[] = [];
  for (const [pageIndex, rects] of boxes) {
    if (rects.length === 0 || pageIndex >= pages) continue;
    const page = doc.loadPage(pageIndex);
    const r = renderPage(page, 2);
    page.destroy();
    rects.forEach((rect, boxNo) => {
      if (!regionIsBlack(r, rect)) notBlack.push(`page ${pageIndex + 1} box ${boxNo + 1}`);
    });
  }
  return {
    id: "boxes-black",
    label: "Every box is solid black in the output",
    pass: notBlack.length === 0,
    detail: notBlack.length ? "Not black: " + notBlack.join(", ") : "All boxes black",
  };
}

/** The bounding rect of a search hit (one or more quads, for a match that
 *  wraps lines), in page space. */
function quadsToRect(quads: mupdf.Quad[]): Rect {
  const xs = quads.flatMap((q) => [q[0], q[2], q[4], q[6]]);
  const ys = quads.flatMap((q) => [q[1], q[3], q[5], q[7]]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Redacted text still visible elsewhere. A warning only: the same words can
 *  legitimately appear in text the user chose not to redact. One combined
 *  warning covers every leftover piece of text, not one per piece, so a run
 *  with several leaks still shows a single toast and a single report line.
 *  The match locations (every occurrence, for every piece) let "Show
 *  matches" point at all of them at once (SPEC §8.3). */
function leakWarnings(doc: mupdf.PDFDocument, redactedStrings: string[]): ReportWarning[] {
  const matches: { page: number; rects: Rect[] }[] = [];
  const clauses: string[] = [];
  const unique = [...new Set(redactedStrings.filter((s) => s.length >= 3))];
  for (const needle of unique) {
    const hitPages: number[] = [];
    for (let i = 0; i < doc.countPages(); i++) {
      const page = doc.loadPage(i);
      const hits = page.search(needle, "");
      page.destroy();
      if (hits.length === 0) continue;
      hitPages.push(i + 1);
      matches.push({ page: i, rects: hits.map(quadsToRect) });
    }
    if (hitPages.length) clauses.push(`"${needle}" on page ${hitPages.join(", ")}`);
  }
  if (clauses.length === 0) return [];
  const detail = clauses.length === 1 ? `Still appears unredacted: ${clauses[0]}.` : `Still appears unredacted: ${clauses.join("; ")}.`;
  return [{ code: "E_REDACT_LEAK", detail, matches }];
}

/** Interior of `rect` (page space) is black in a render. A 1pt inset avoids
 *  anti-aliased edges. */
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

