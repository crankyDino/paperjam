// Legacy synchronous API for the pre-Svelte UI (src/app.ts), built on the
// new engine modules. Removed with app.ts in Phase 2 step 4.

import * as mupdf from "mupdf";
import { openPdf, hasLayers, renderPage, sanitize, save, textInside, withDoc, withPage } from "./engine/core.ts";
import { EngineError } from "./engine/errors.ts";
import { rasterisePages } from "./engine/ops/rasterise.ts";
import { verifyRedaction, type RedactionVerifyInput } from "./engine/verify/redaction.ts";
import type { Rect, RenderedPage, VerifyReport } from "./types.ts";

export class PasswordRequiredError extends Error {
  constructor() {
    super("This PDF is password protected.");
  }
}

export class RedactionSession {
  private constructor(private readonly doc: mupdf.PDFDocument) {}

  static open(bytes: Uint8Array, password?: string): RedactionSession {
    let doc: mupdf.PDFDocument;
    try {
      doc = openPdf(bytes, password);
    } catch (e) {
      if (e instanceof EngineError && (e.code === "E_PASSWORD_REQUIRED" || e.code === "E_PASSWORD_WRONG")) {
        throw new PasswordRequiredError();
      }
      throw e;
    }
    doc.bake(true, true);
    return new RedactionSession(doc);
  }

  get pageCount(): number {
    return this.doc.countPages();
  }

  hasHiddenLayers(): boolean {
    return hasLayers(this.doc);
  }

  render(pageIndex: number, scale: number): RenderedPage {
    return withPage(this.doc, pageIndex, (p) => renderPage(p, scale));
  }

  textInside(pageIndex: number, rects: Rect[]): string[] {
    return withPage(this.doc, pageIndex, (p) => textInside(p, rects));
  }

  applyRedactions(pageIndex: number, rects: Rect[]): void {
    if (rects.length === 0) return;
    withPage(this.doc, pageIndex, (page) => {
      for (const r of rects) page.createAnnotation("Redact").setRect(r);
      page.applyRedactions(
        true,
        mupdf.PDFPage.REDACT_IMAGE_PIXELS,
        mupdf.PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED,
        mupdf.PDFPage.REDACT_TEXT_REMOVE,
      );
    });
  }

  exportTrue(): Uint8Array {
    return withDoc(new mupdf.PDFDocument(save(this.doc, "encrypt=none")), (copy) => {
      sanitize(copy);
      return save(copy);
    });
  }

  exportFlatten(scale: number, jpegQuality: number): Uint8Array {
    return rasterisePages(this.doc, { dpi: scale * 72, jpegQuality });
  }

  destroy(): void {
    this.doc.destroy();
  }
}

export function verify(input: RedactionVerifyInput): VerifyReport {
  const { checks, warnings } = verifyRedaction(input);
  return {
    ok: checks.every((c) => c.pass),
    checks: checks.map((c) => ({ name: c.label, ok: c.pass, detail: c.detail ?? "" })),
    warnings: warnings.map((w) => w.detail),
  };
}
